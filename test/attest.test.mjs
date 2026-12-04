// The signature check (worker/attest.js), against two real attestations from
// public repositories: both made by a reusable workflow, one called at a tag
// and one at a commit. Neither is ours, so each test says which signer and
// release to accept; the last test is the rule the site itself applies.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AttestError, RELEASES, SIGNER, verifyAttestation } from '../worker/attest.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
// rules_scala-v7.4.1.tar.gz, signed by bazel-contrib's release workflow called at refs/tags/v7.4.0.
const BY_TAG = { bundle: fixture('attestation-by-tag'), digest: '1f8eb60ae5bd6d7ad08c8e54edcb1492eaf08cceaa9579152d06d2033b4a689d' };
const TAG_SIGNER = /^https:\/\/github\.com\/bazel-contrib\/\.github\/\.github\/workflows\/release_ruleset\.yaml@refs\/tags\/v(\d+\.\d+\.\d+)$/;
const TAG_RELEASES = { '7.4.0': 'af28703814cf26522cf5e44d219efece91293123' };
// protobuf-javascript-4.0.3.tar.gz, signed by the same workflow called at a commit.
const BY_SHA = { bundle: fixture('attestation-by-sha'), digest: 'db4cb051f7db469753b3aa1e1debc47efad21c7f12cc440c31cf0bf10d3c058d' };

const refused = (asked, options, words) => assert.rejects(verifyAttestation(asked, options), (error) => error instanceof AttestError && (!words || words.test(error.message)));

test('a real signature checks, and says who signed and where it ran', async () => {
  const signer = await verifyAttestation({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest] }, { signer: TAG_SIGNER, releases: TAG_RELEASES });
  assert.deepEqual(signer, {
    workflow: 'https://github.com/bazel-contrib/.github/.github/workflows/release_ruleset.yaml@refs/tags/v7.4.0',
    version: '7.4.0',
    commit: 'af28703814cf26522cf5e44d219efece91293123',
    repository: 'bazel-contrib/rules_scala',
    run: 'https://github.com/bazel-contrib/rules_scala/actions/runs/40702579020/attempts/1',
  });
});

test('it is refused for other files, another signer, an unknown release or a moved tag', async () => {
  const options = { signer: TAG_SIGNER, releases: TAG_RELEASES };
  await refused({ bundle: BY_TAG.bundle, digests: [BY_SHA.digest] }, options, /other files/);
  // Every digest has to be covered, not just one of them.
  await refused({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest, BY_SHA.digest] }, options, /other files/);
  await refused({ bundle: BY_TAG.bundle, digests: [] }, options);
  await refused({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest] }, { ...options, signer: /^https:\/\/github\.com\/someone\/else\/\.github\/workflows\/draw\.yml@refs\/tags\/v(\d+\.\d+\.\d+)$/ });
  await refused({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest] }, { ...options, releases: {} }, /don’t accept runs from/);
  await refused({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest] }, { ...options, releases: { '7.4.0': 'b'.repeat(40) } }, /don’t accept runs from/);
});

test('a workflow called at a commit rather than a release tag is refused, whatever the commit', async () => {
  // This is how a fork's copy of the workflow would be called: the certificate still names the repository.
  const anyRef = /^https:\/\/github\.com\/bazel-contrib\/\.github\/\.github\/workflows\/release_ruleset\.yaml@(.+)$/;
  assert.equal((await verifyAttestation({ bundle: BY_SHA.bundle, digests: [BY_SHA.digest] }, { signer: anyRef, releases: { a841d62420f41a87a601fb331f3c2c2cc088506e: 'a841d62420f41a87a601fb331f3c2c2cc088506e' } })).commit, 'a841d62420f41a87a601fb331f3c2c2cc088506e');
  await refused({ bundle: BY_SHA.bundle, digests: [BY_SHA.digest] }, { signer: TAG_SIGNER, releases: TAG_RELEASES });
});

test('a tampered signature, payload or certificate is refused', async () => {
  const options = { signer: TAG_SIGNER, releases: TAG_RELEASES };
  const changed = (edit) => {
    const bundle = structuredClone(BY_TAG.bundle);
    edit(bundle);
    return { bundle, digests: [BY_TAG.digest] };
  };
  const flip = (base64) => {
    const bytes = Buffer.from(base64, 'base64');
    bytes[bytes.length >> 1] ^= 1;
    return bytes.toString('base64');
  };
  await refused(changed((b) => (b.dsseEnvelope.signatures[0].sig = flip(b.dsseEnvelope.signatures[0].sig))), options, /doesn’t check out/);
  await refused(changed((b) => (b.dsseEnvelope.payload = Buffer.from(Buffer.from(b.dsseEnvelope.payload, 'base64').toString().replace(BY_TAG.digest, BY_SHA.digest)).toString('base64'))), options, /doesn’t check out/);
  await refused(changed((b) => (b.verificationMaterial.certificate.rawBytes = flip(b.verificationMaterial.certificate.rawBytes))), options, /doesn’t check out/);
  await refused(changed((b) => (b.verificationMaterial.certificate = BY_SHA.bundle.verificationMaterial.certificate)), options, /doesn’t check out/);
  await refused(changed((b) => delete b.verificationMaterial.tlogEntries), options, /doesn’t check out/);
  await refused({ bundle: {}, digests: [BY_TAG.digest] }, options, /doesn’t check out/);
  await refused({ bundle: 'nonsense', digests: [BY_TAG.digest] }, options, /doesn’t check out/);
});

test('the site accepts only our own workflow, at a release tag we list', async () => {
  assert.match('https://github.com/vectorbench/vectorbench/.github/workflows/draw.yml@refs/tags/v3.1.0', SIGNER);
  for (const other of [
    'https://github.com/vectorbench/vectorbench/.github/workflows/draw.yml@refs/heads/main',
    'https://github.com/vectorbench/vectorbench/.github/workflows/draw.yml@refs/pull/12/head',
    `https://github.com/vectorbench/vectorbench/.github/workflows/draw.yml@${'a'.repeat(40)}`,
    'https://github.com/vectorbench/vectorbench/.github/workflows/ci.yml@refs/tags/v3.1.0',
    'https://github.com/someone/vectorbench/.github/workflows/draw.yml@refs/tags/v3.1.0',
    'https://github.com/vectorbench/vectorbench/.github/workflows/draw.yml@refs/tags/v3.1.0-evil',
    'https://github.com/vectorbench/vectorbenchx/.github/workflows/draw.yml@refs/tags/v3.1.0',
  ]) assert.doesNotMatch(other, SIGNER);
  for (const [version, commit] of Object.entries(RELEASES)) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.match(commit, /^[0-9a-f]{40}$/);
  }
  // Someone else's valid signature is not ours.
  await refused({ bundle: BY_TAG.bundle, digests: [BY_TAG.digest] });
});
