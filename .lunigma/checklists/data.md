# Well-Architected — Data (backups, access, environments)

Written for the failures that actually happen when an agent builds fast: an agent
that runs a destructive command against a live database, and apps whose database is
readable by anyone because an access rule was never turned on. Consult this whenever
an initiative stores real data, adds a database, or connects to one that already
exists, before accepting the infra gate.

## Principles
- **An instruction is not a control.** "Do not touch production" in a prompt or a
  plan protects nothing. What protects is what the agent *can* reach: give it a
  development copy and nothing else.
- **Separate environments.** Development and production use different databases and
  different credentials. The agent works with the development ones. Production
  credentials never go into the project, the agent's environment, or a prompt.
- **Back up before you need it, and prove you can restore.** A backup nobody has
  restored is a guess. Before real data goes in: say where the backup lives, how
  often it runs, and do one restore into a scratch copy and check it.
- **Keep one backup the agent cannot change.** A copy stored somewhere the agent has
  no write access to (a different account or a read-only snapshot).
- **Deny by default.** A new table is closed to everyone until a rule opens it.

## Supabase / Postgres
- **Turn row-level security (RLS) on for every table that holds user data**, then
  write the policies. A table without RLS is readable and writable by anyone who has
  the public (anon) key, and that key ships to every browser.
- **Check it, don't assume it.** After a change, list the tables and confirm each one
  has RLS enabled and at least one policy. Run the project's security advisor if the
  platform has one.
- **The service-role key never goes in client code**, in the repo, or in `.env.example`.
  It bypasses RLS entirely.
- **Migrations, not hand edits.** Schema changes go through versioned migrations that
  can be reviewed and replayed on a copy first, never typed against production.

## Watch for (breakpoints — surface these to the person)
- A command or tool that **drops, truncates, deletes or overwrites** data, or runs a
  migration, against anything that is not a development copy.
- **No backup**, or a backup that has never been restored, for data someone would miss.
- A table that holds **personal or customer data without row-level security**.
- A **production credential** needed to proceed. Stop and ask; do not paste it in.
- **Data copied from production** into development (it carries the same privacy duties).

## In the infra gate
State which database the work touches and whether it is a development copy, where the
backup is and when it was last restored, and which tables hold real data and how each
one is protected. Anything that touches production data is a decision for the person
(and likely engineering), not a silent step.
