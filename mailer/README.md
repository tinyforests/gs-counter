# Counter sign-in email delivery

Live deployment: https://counter.gardenerandson.com/
Supabase: etusezzqkjvbyackadag (Sydney).
Initial steward/admin: tyson@gardenerandson.com.
Workspace sender: hello@gardenerandson.com, display name Gardener & Son — Counter.
Sending uses GmailApp with an explicit from, which only works while that address is a verified "Send mail as" alias on the Google account that owns this script. Without the alias Gmail quietly sends as the account's own address instead, and links go to spam (3 Dec 2026: links from hello@lundbech.me were being filtered).
Apps Script: https://script.google.com/home/projects/1wTo_dR8xqxULRrrlOOkFuLC-ExNzG1qhf8qDb4KTau0ZMMq9HH7I0WCc/edit

The enabled Supabase Send Email hook calls public.counter_send_email. It checks the steward list and queues auth emails in the private counter_mail schema. The Apps Script deliverCounterMail trigger polls once a minute using a dedicated credential in Script Properties. Only its SHA-256 digest is stored in counter_mail.config. The script has no service-role key and no access to sales, stock, or customer records.

Only the newest pending link per email/action is delivered. Queued links expire after 15 minutes; sent tokens are cleared immediately. Failed sends retry up to five claims. Two-minute leases and script delivery markers reduce duplicates after network failures. Email delivery cannot be guaranteed exactly once.

Add lower-case emails to public.stewards to add staff; no script changes are needed. Supported actions are signup, magiclink, recovery and invite. Email-address changes are rejected; administer steward changes through Supabase.

If mail stops, inspect Apps Script Executions and Google send quota, then counter_mail.outbox state/attempts without selecting token_hash. Re-running setupMailer repairs its trigger and preserves the credential.

A job stuck at `state=pending` with rising `attempts`, while every execution still reports Completed, is the signature of a missing Google permission. `deliverCounterMail` catches its own send errors, so the editor never offers its "Review permissions" card. Run **authoriseMailer** by hand from the editor: it calls Gmail outside a try/catch purely to raise that card, and confirms SENDER is a verified alias. Do this after any change to which Google services this script uses — the minute trigger runs under a stored authorisation and will keep failing silently until the new scopes are approved once. Changing `Code.gs` in this repository changes nothing by itself; paste it into the Apps Script project. Never put the credential in source, browser config or logs. Rotation requires updating Script Properties and its database hash together.

The page acknowledges queue acceptance, not inbox delivery. Allow a minute or two and check spam. GitHub Pages is publicly reachable; records require steward sign-in. The earlier Sites copy remains owner-private. counter.gardenerandson.com is live (CNAME ships inside the Pages artifact).
