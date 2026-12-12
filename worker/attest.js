// Checks GitHub's signature on a drawing made by `vectorbench draw`
// (.github/workflows/draw.yml, scripts/verified.mjs): a Sigstore bundle from
// actions/attest-build-provenance, checked here with Sigstore's own
// libraries against a copy of its public trusted root (sigstore-root.json).
//
// What has to hold for a drawing to count as signed:
//   - the signature, the certificate's chain to Sigstore's root, the
//     certificate-transparency stamp and the transparency-log entry all check
//   - the certificate was issued to a GitHub Actions job (the OIDC issuer)
//   - that job was OUR workflow at a RELEASE TAG (SIGNER), and the tag's
//     commit is one we released (RELEASES). A caller can point at any commit
//     by its SHA, a fork's included, and the certificate would still name our
//     repository: only the tag form, at a commit we know, is our code
//   - it ran on a GitHub-hosted runner, not a machine of the caller's
//   - the signed statement names every digest asked about (the drawing and
//     the record of its run)
//
// sigstore-root.json is targets/trusted_root.json from sigstore/root-signing
// (`gh attestation trusted-root` prints the same). It changes when Sigstore
// rotates a key or adds a log, a few times a year; with a stale copy new
// signatures are refused, never wrongly accepted.

import { bundleFromJSON } from '@sigstore/bundle';
import { ASN1Obj, X509Certificate } from '@sigstore/core';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { Verifier, toSignedEntity, toTrustMaterial } from '@sigstore/verify';
import trustedRoot from './sigstore-root.json' with { type: 'json' };

export class AttestError extends Error {
  name = 'AttestError';
}

const ISSUER = 'https://token.actions.githubusercontent.com';
/** Our drawing workflow, called at a release tag. The group is the version. */
export const SIGNER = /^https:\/\/github\.com\/vectorbench\/vectorbench\/\.github\/workflows\/draw\.yml@refs\/tags\/v(\d+\.\d+\.\d+)$/;
/**
 * The releases whose runs we accept: version -> the commit its tag is on in
 * github.com/vectorbench/vectorbench. Add a release here when it is tagged
 * (RUNBOOK.md); take one out to stop accepting its runs.
 */
export const RELEASES = {
  '3.1.0': 'd392b4414b591186b95f95f556024e1200d70fab',
  '3.1.1': '6733950221996231031c3e9689add86f4da2fefd',
  '3.1.2': '193569743b67e2dfc258beabbf973e453cde091e',
  '3.1.3': '61663dcf5d0028ef030c69bae5ab17268a4d8ca9',
  '4.0.0': '4860ec14861f8c0449efdaf8260029364b21fb73',
};

// The certificate's fields (https://github.com/sigstore/fulcio/blob/main/docs/oid-info.md).
const OID = {
  issuer: '1.3.6.1.4.1.57264.1.8',
  signer: '1.3.6.1.4.1.57264.1.9', // the workflow that ran the job, at its ref: also the certificate's subject
  signerDigest: '1.3.6.1.4.1.57264.1.10', // that workflow's commit
  runner: '1.3.6.1.4.1.57264.1.11',
  repository: '1.3.6.1.4.1.57264.1.12', // where the run happened: the partner's
  run: '1.3.6.1.4.1.57264.1.21',
};

let shared;
const verifier = () =>
  (shared ??= new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)), {
    tlogThreshold: 1, // in the transparency log
    ctlogThreshold: 1, // the certificate is in a certificate-transparency log
    timestampThreshold: 1, // signed while the certificate was valid
  }));

/**
 * Checks `bundle` (one Sigstore bundle, parsed) is our workflow's signature
 * over every one of `digests` (SHA-256, hex). Answers who signed:
 * { workflow, version, commit, repository, run }. Throws AttestError saying
 * what is wrong, in words for the sender. `signer` and `releases` are ours
 * unless a test says otherwise.
 */
export async function verifyAttestation({ bundle, digests }, { signer = SIGNER, releases = RELEASES } = {}) {
  let parsed;
  let statement;
  let certificate;
  try {
    parsed = bundleFromJSON(bundle);
    if (parsed.content.$case !== 'dsseEnvelope') throw new Error('not an attestation');
    const material = parsed.verificationMaterial.content;
    certificate = X509Certificate.parse(material.$case === 'certificate' ? material.certificate.rawBytes : material.x509CertificateChain.certificates[0].rawBytes);
    // The signature, the chain, the logs, and that the certificate's subject is the signer we expect.
    verifier().verify(toSignedEntity(parsed), { subjectAlternativeName: signer, extensions: { issuer: ISSUER } });
    const envelope = parsed.content.dsseEnvelope;
    if (envelope.payloadType !== 'application/vnd.in-toto+json') throw new Error('not an in-toto statement');
    statement = JSON.parse(new TextDecoder().decode(envelope.payload));
  } catch (error) {
    throw new AttestError(`GitHub’s signature for this SVG doesn’t check out (${String(error?.message ?? error).slice(0, 160)}). It has to be the one \`vectorbench draw\` left beside it, made by our workflow at a release.`);
  }

  const field = (oid) => {
    const extension = certificate.extension(oid);
    return extension ? ASN1Obj.parseBuffer(extension.value).value.toString('utf8') : '';
  };
  const workflow = field(OID.signer);
  const version = signer.exec(workflow)?.[1];
  const commit = field(OID.signerDigest);
  if (field(OID.issuer) !== ISSUER || !version || workflow !== certificate.subjectAltName) throw new AttestError('This SVG wasn’t signed by VectorBench’s drawing workflow at a release.');
  if (!Object.hasOwn(releases, version) || releases[version] !== commit) throw new AttestError(`This SVG was signed by version ${version} of the drawing workflow, which we don’t accept runs from. Draw with \`npx vectorbench@latest draw\`.`);
  if (field(OID.runner) !== 'github-hosted') throw new AttestError('This SVG was made on a runner of the sender’s own, not one of GitHub’s.');

  const signed = new Set((Array.isArray(statement?.subject) ? statement.subject : []).map((subject) => subject?.digest?.sha256));
  if (statement?._type !== 'https://in-toto.io/Statement/v1' || statement.predicateType !== 'https://slsa.dev/provenance/v1') throw new AttestError('GitHub’s signature here isn’t one for a drawing run.');
  if (!digests.length || !digests.every((digest) => signed.has(digest))) throw new AttestError('This signature is for other files: the SVG or its record has been changed since it was signed.');

  const run = field(OID.run);
  return {
    workflow,
    version,
    commit,
    repository: field(OID.repository).replace(/^https:\/\/github\.com\//, ''),
    run: /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+\/attempts\/\d+$/.test(run) ? run : null,
  };
}
