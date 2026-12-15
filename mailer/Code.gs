/** G&S Counter — private Apps Script mail worker. No public web deployment. */
// The address sign-in links return to. It must match a redirect URL allowed in
// Supabase Auth, and the live Apps Script project has its own copy of this
// file — changing it here does nothing until it is pasted in there.
const COUNTER_URL = 'https://counter.gardenerandson.com/';
const SUPABASE_URL = 'https://etusezzqkjvbyackadag.supabase.co';
const PUBLIC_API_KEY = 'sb_publishable_l39cEER1HlCOOZ_rBXS9HQ_EElvijk5';
/** SENDER: hello@gardenerandson.com, via GmailApp (changed 15 Dec 2026).
 *
 *  MailApp could not set a sender, so sign-in mail went out as
 *  hello@lundbech.me ("Cabin Fever") and landed in spam. GmailApp can, but it
 *  needs the https://mail.google.com/ scope, and Apps Script will not use a new
 *  scope until a person approves it by hand. Until then every run still says
 *  "Completed" while mail sits at state=pending (this took the mailer down for
 *  two hours on 5 Dec).
 *
 *  So when this file is pasted into the live project, in the same sitting:
 *    1. Save.
 *    2. Pick approveSender in the function menu and press Run.
 *    3. Approve the Google permissions prompt (Advanced → Go to project if
 *       Google warns about an unverified app).
 *    4. The log should say "Sender ready: hello@gardenerandson.com".
 *  hello@gardenerandson.com must stay a verified "Send mail as" alias on the
 *  owning account (it is, and is the default). */
const SENDER = 'hello@gardenerandson.com';
const SENDER_NAME = 'Gardener & Son';

/** Run by hand once after pasting this file in. Approves the Gmail scope and
 *  checks the alias is there. Sends nothing. */
function approveSender() {
  const aliases = GmailApp.getAliases();
  const own = Session.getEffectiveUser().getEmail();
  if (own !== SENDER && aliases.indexOf(SENDER) < 0) {
    throw new Error(SENDER + ' is not a Send-mail-as alias on ' + own);
  }
  console.log('Sender ready: ' + SENDER);
}

/** Run once yourself, approve Google permissions, and retain the execution log. */

function setupMailer() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('COUNTER_MAILER_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('COUNTER_MAILER_TOKEN', token);
  }
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token, Utilities.Charset.UTF_8);
  const hash = digest.map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
  console.log('COUNTER_MAILER_TOKEN_HASH=' + hash);
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'deliverCounterMail')) {
    ScriptApp.newTrigger('deliverCounterMail').timeBased().everyMinutes(1).create();
  }
  console.log('Minute trigger installed. The database must be configured before delivery starts.');
}

function counterRpc_(name, payload) {
  const token = PropertiesService.getScriptProperties().getProperty('COUNTER_MAILER_TOKEN');
  if (!token) throw new Error('Run setupMailer first.');
  const response = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'post', contentType: 'application/json',
    headers: { apikey: PUBLIC_API_KEY },
    payload: JSON.stringify(Object.assign({ p_mailer_token: token }, payload || {})),
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() >= 300) {
    // Never log the response body: queued sign-in tokens are credentials.
    throw new Error('Counter mail API returned HTTP ' + response.getResponseCode());
  }
  return JSON.parse(response.getContentText() || 'null');
}

function counterMessage_(job) {
  if (!['signup', 'magiclink', 'recovery', 'invite'].includes(job.action)) throw new Error('Unsupported email action');
  if (!/^[a-f0-9]+$/i.test(job.token_hash) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(job.email)) throw new Error('Invalid mail job');
  const code = job.code && /^[0-9]{6,10}$/.test(job.code) ? job.code : '';
  const url = SUPABASE_URL + '/auth/v1/verify?token=' + encodeURIComponent(job.token_hash) +
    '&type=' + encodeURIComponent(job.action) + '&redirect_to=' + encodeURIComponent(COUNTER_URL);
  const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const subject = code ? 'Your G&S Counter code: ' + code : 'Your G&S Counter sign-in link';
  const body = (code ? 'Your sign-in code for the Gardener & Son counter:\n\n    ' + code +
      '\n\nType it on the counter screen. It works on any device.\n\nOr tap this link on the device you are signing in on:\n\n'
    : 'Sign in to the Gardener & Son counter:\n\n') + url +
    '\n\nIf you did not ask for this, ignore this email. Do not forward it.';
  const html = '<div style="font-family:Georgia,serif;max-width:520px;margin:32px auto;color:#27352a"><p>Gardener &amp; Son</p><h1>The counter.</h1>' +
    (code ? '<p>Your sign-in code. Type it on the counter screen; it works whichever device you read this on.</p>' +
      '<p style="font:600 34px/1.2 Menlo,Consolas,monospace;letter-spacing:8px;margin:24px 0">' + code + '</p>' +
      '<p style="font:14px Arial,sans-serif;color:#555">Or tap the button on the device you are signing in on.</p>'
    : '<p>Use this link to sign in on this device.</p>') +
    '<p style="margin:28px 0"><a style="background:#27352a;color:white;padding:14px 22px;text-decoration:none" href="' + escape(url) + '">Sign in to the counter</a></p>' +
    '<p style="font:13px Arial,sans-serif;color:#666">If you did not ask for this, ignore this email. Do not forward it.</p></div>';
  return { to: job.email, subject: subject, body: body, htmlBody: html };
}

function deliverCounterMail() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const quota = MailApp.getRemainingDailyQuota();
    if (quota < 1) { console.warn('Google daily email quota exhausted; queued mail will wait.'); return; }
    const jobs = counterRpc_('counter_claim_mail', { p_limit: Math.min(10, quota) });
    let delivered = 0;
    for (const job of jobs) {
      const marker = 'SENT_' + job.id;
      let sent = !!props.getProperty(marker);
      if (!sent) {
        try {
          // GmailApp so it can send as hello@gardenerandson.com: see the note at the top.
          const m = counterMessage_(job);
          GmailApp.sendEmail(m.to, m.subject, m.body, { from: SENDER, name: SENDER_NAME, htmlBody: m.htmlBody });
          sent = true;
          props.setProperty(marker, String(Date.now()));
        } catch (e) {
          // Name the reason. A bare "it will retry" hid a missing Gmail
          // authorisation for hours on 5 Dec — if this says "permission",
          // run approveSender by hand: the run still reported
          // "Completed" and the job sat pending. Never log job.to or the
          // message body here — the link in it is a live credential.
          console.warn('An email could not be sent; it will retry. ' + (e && e.message ? e.message : e));
        }
      }
      // If acknowledgement fails, keep the marker so the next lease does not resend.
      counterRpc_('counter_finish_mail', { p_id: job.id, p_lease: job.lease, p_sent: sent });
      if (sent) delivered++;
    }
    for (const [key, value] of Object.entries(props.getProperties())) {
      if (key.startsWith('SENT_') && Date.now() - Number(value) > 86400000) props.deleteProperty(key);
    }
    if (jobs.length) console.log('Counter mail processed: ' + jobs.length + '; delivered: ' + delivered);
  } finally { lock.releaseLock(); }
}
