# Counter sign-in email delivery

Live deployment: https://counter.gardenerandson.com/
Supabase: etusezzqkjvbyackadag (Sydney).
Initial steward/admin: tyson@gardenerandson.com.
Workspace sender: hello@lundbech.me — the account that owns the script. Sending uses MailApp, which cannot set a sender, so links do not come from hello@gardenerandson.com and sometimes land in spam. This is a known fault, left in place deliberately; the header comment in `Code.gs` explains what changing it costs and why a GmailApp version must not be pasted in without someone present to approve the scope. hello@gardenerandson.com is already a verified "Send mail as" alias on that account, and the default, so only steps 2 and 3 in that comment remain.
Apps Script: https://script.google.com/home/projects/1wTo_dR8xqxULRrrlOOkFuLC-ExNzG1qhf8qDb4KTau0ZMMq9HH7I0WCc/edit

The enabled Supabase Send Email hook calls public.counter_send_email. It checks the steward list and queues auth emails in the private counter_mail schema. The Apps Script deliverCounterMail trigger polls once a minute using a dedicated credential in Script Properties. Only its SHA-256 digest is stored in counter_mail.config. The script has no service-role key and no access to sales, stock, or customer records.

Only the newest pending link per email/action is delivered. Queued links expire after 15 minutes; sent tokens are cleared immediately. Failed sends retry up to five claims. Two-minute leases and script delivery markers reduce duplicates after network failures. Email delivery cannot be guaranteed exactly once.

Add lower-case emails to public.stewards to add staff; no script changes are needed. Supported actions are signup, magiclink, recovery and invite. Email-address changes are rejected; administer steward changes through Supabase.

If mail stops, inspect Apps Script Executions and Google send quota, then counter_mail.outbox state/attempts without selecting token_hash. Re-running setupMailer repairs its trigger and preserves the credential.

A job stuck at `state=pending` with rising `attempts`, while every execution still reports Completed, is the signature of a missing Google permission. `deliverCounterMail` catches its own send errors, so the editor never offers its "Review permissions" card and nothing says what is wrong; the caught error is logged, so read the execution's Cloud logs. The minute trigger runs under a stored authorisation and keeps failing silently until any new scope is approved by hand. Changing `Code.gs` in this repository changes nothing by itself; paste it into the Apps Script project. Never put the credential in source, browser config or logs. Rotation requires updating Script Properties and its database hash together.

The page acknowledges queue acceptance, not inbox delivery. Allow a minute or two and check spam. GitHub Pages is publicly reachable; records require steward sign-in. The earlier Sites copy remains owner-private. counter.gardenerandson.com is live (CNAME ships inside the Pages artifact).
