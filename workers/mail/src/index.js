// Inbound mail for @vectorbench.ai. Email Routing hands each message here: it
// is stored in D1 first, so nothing is lost if forwarding fails, then a copy
// goes to FORWARD_TO. Mail to an address in KEEP_ONLY (the labs' newsletters,
// read by the site's news tracker) is kept and not forwarded.

import PostalMime from 'postal-mime';

// D1 caps a row at 2 MB, counted in bytes. The parsed bodies are clipped by
// UTF-8 bytes (CJK text is 3 bytes a character), and the raw MIME is kept only
// when it and both bodies together fit under ROW_BUDGET, leaving room for the
// header columns.
const BODY_LIMIT = 300_000;
const ROW_BUDGET = 1_900_000;
const FIELD_LIMIT = 2_000;
const ATTACHMENTS_LIMIT = 100;

// Addresses whose mail is only kept: nobody needs the labs' newsletters in their own inbox.
const KEEP_ONLY = new Set(['news@vectorbench.ai']);

const encoder = new TextEncoder();

// Clip to at most `limit` UTF-8 bytes without splitting a character.
function clipBytes(value, limit) {
  if (typeof value !== 'string') return { text: null, bytes: 0 };
  let bytes = encoder.encode(value);
  if (bytes.length <= limit) return { text: value, bytes: bytes.length };
  bytes = bytes.subarray(0, limit);
  const text = new TextDecoder().decode(bytes).replace(/\uFFFD+$/, '');
  return { text, bytes: encoder.encode(text).length };
}

const clip = (value, limit = FIELD_LIMIT) => (typeof value === 'string' ? value.slice(0, limit) : null);

const addresses = (list) =>
  (list ?? []).map(({ name, address }) => (name ? `${name} <${address}>` : address)).join(', ') || null;

// Cloudflare prepends its own Authentication-Results header; only that one is
// trusted. Headers.get() joins every occurrence with ", ", so a sender-supplied
// Authentication-Results header would ride along after Cloudflare's: split the
// joined value where a new header starts (", <authserv-id>;") and keep the
// first part, which is Cloudflare's. It can carry two SPF results, one for the HELO name and one for the envelope
// sender; the envelope sender (smtp.mailfrom) is the one that counts.
function authentication(headers) {
  const header = (headers.get('authentication-results') ?? '').split(/,\s*(?=[\w.-]+\s*;)/)[0].trim();
  if (!header.startsWith('mx.cloudflare.net')) return { spf: null, dkim: null, dmarc: null };
  const clauses = header.split(';').map((clause) => clause.trim());
  const result = (method, prefer) => {
    const matching = clauses.filter((clause) => clause.startsWith(`${method}=`));
    const clause = matching.find((c) => prefer && c.includes(prefer)) ?? matching[0];
    return clause?.match(/^\w+=(\w+)/)?.[1] ?? null;
  };
  return { spf: result('spf', 'smtp.mailfrom='), dkim: result('dkim'), dmarc: result('dmarc') };
}

const newId = () => `${Date.now().toString(36).padStart(9, '0')}-${crypto.randomUUID().slice(0, 8)}`;

export default {
  async email(message, env) {
    const buffer = await new Response(message.raw).arrayBuffer();
    let mail = {};
    try {
      mail = await PostalMime.parse(buffer);
    } catch (error) {
      console.error('parse failed', String(error));
    }

    const textBody = clipBytes(mail.text, BODY_LIMIT);
    const htmlBody = clipBytes(mail.html, BODY_LIMIT);
    const keepRaw = buffer.byteLength + textBody.bytes + htmlBody.bytes <= ROW_BUDGET;

    const id = newId();
    const auth = authentication(message.headers);
    let stored = false;
    try {
      await env.DB.prepare(
        `INSERT INTO messages (
          id, received_at, envelope_from, envelope_to, from_name, from_address,
          to_header, cc_header, reply_to, subject, message_id, in_reply_to,
          references_header, text_body, html_body, attachments, raw_size, raw,
          spf, dkim, dmarc
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)`,
      )
        .bind(
          id,
          new Date().toISOString(),
          message.from,
          message.to,
          clip(mail.from?.name) || null,
          clip(mail.from?.address),
          clip(addresses(mail.to)),
          clip(addresses(mail.cc)),
          clip(addresses(mail.replyTo)),
          clip(mail.subject ?? message.headers.get('subject')),
          clip(mail.messageId),
          clip(mail.inReplyTo),
          clip(mail.references),
          textBody.text,
          htmlBody.text,
          JSON.stringify(
            (mail.attachments ?? []).slice(0, ATTACHMENTS_LIMIT).map((a) => ({
              filename: a.filename ?? null,
              mimeType: a.mimeType ?? null,
              size: a.content?.byteLength ?? a.content?.length ?? 0,
            })),
          ),
          message.rawSize,
          keepRaw ? buffer : null,
          auth.spf,
          auth.dkim,
          auth.dmarc,
        )
        .run();
      stored = true;
    } catch (error) {
      console.error('store failed', id, String(error));
    }

    let forwardedTo = null;
    let forwardError = null;
    const keepOnly = KEEP_ONLY.has(String(message.to ?? '').toLowerCase());
    if (env.FORWARD_TO && !(keepOnly && stored)) {
      try {
        if (!message.canBeForwarded) throw new Error('message cannot be forwarded');
        await message.forward(env.FORWARD_TO);
        forwardedTo = env.FORWARD_TO;
      } catch (error) {
        forwardError = String(error?.message ?? error).slice(0, 500);
        console.error('forward failed', id, forwardError);
      }
    }

    if (stored) {
      await env.DB.prepare('UPDATE messages SET forwarded_to = ?2, forward_error = ?3 WHERE id = ?1')
        .bind(id, forwardedTo, forwardError)
        .run()
        .catch((error) => console.error('forward status not saved', id, String(error)));
    }

    // Neither kept nor forwarded: bounce, so the sender knows it didn't arrive.
    if (!stored && !forwardedTo) message.setReject('Mailbox temporarily unavailable. Please try again later.');
  },
};
