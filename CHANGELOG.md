# Changelog

## 0.6.0

- Runs on DSH 0.4 as well: `engines.dsh` now ends below 0.5 (it was `<0.4.0-0`). Checked on DSH 0.4.0-rc.1; 0.3 keeps working.

## 0.5.1

- The page of the right person every time: a channel that records the sender in its own `agent/pre-step` hook, and loaded before this plugin, did so only after the page was picked, so that person got the common page. The plugin now always looks last, whatever the load order.

## 0.5.0

- A now page per person: `page.people` gives the people you name (by the recorded sender, `channel:id`) a file of their own. Everyone else, a message without a recorded sender, and a step that carries messages from different people get `page.file`, so keep that one to what anyone may read. When someone with another page writes in the same chat, they get theirs whole, never a comparison with the other one.

## 0.4.0

- A now page: with `page.file` set, every chat a person writes in gets one short text file in front of its first message, again after a compaction, and later only the list lines that changed since that chat last saw it. `page.command` keeps the file fresh, `page.models` limits it to the models you name, `page.maxBytes` cuts it at a line. Off by default; subagents and scheduled prompts never get it.

## 0.3.1

- Runs on DSH 0.3: the plugin record for a skipped recall is written with `appendPluginRecord` from `@deepseek-ai/dsh-session-store`, where 0.3 moved it, and from `@deepseek-ai/dsh-session` on 0.2.2. Before, the plugin failed to load on 0.3. `engines.dsh` is `>=0.2.2-rc.1 <0.4.0-0`; both session packages are optional peers.

## 0.3.0

- The pictures sent with a message go to rummage as `images` (file paths in DSH's attachment store, up to four), so recall can search with them (rummage 0.30 adds items whose pictures look alike to the leads, without delaying the leads the words find). A message of only pictures is recalled for too; before, it had no words and was skipped. An older rummage ignores the field.
## 0.2.2

- A prompt another agent sent through a client (a session's brief, a scheduled job's prompt, an outside script) no longer counts as a person's message: the recorded sender (`source.principal`) decides, and its agent kinds are skipped. Sender lines in the text are no longer parsed; channels record the sender as metadata.

## 0.2.1

- Work with rummage 0.16: the row shows the scope name and the badge shows a memory pause (rummage sends `scope` and `paused` as objects, which 0.2.0 ignored).
- `/rummage-pause` and `/rummage-resume` use rummage's slash-command hook (`pause --hook`), so `recall 2h`, `here`, `private` and the rest are read by rummage; before, a duration made `rummage pause` fail with a usage error.
- The badge asks `rummage status --line --json` without the unsupported `--session` option, so it works between messages, and does not repeat a pause already in rummage's status line.

## 0.2.0

- The hook input carries the session's working directory (`cwd`) and `harness: "dsh"`, so rummage can pick the project scope.
- Rummage's `rummage` status object from each reply (scope, index progress, pause) is kept on the leads message or skip record and shown in the row.
- A memory badge above the composer while the project's index is being built, paused or failed, or memory is paused.
- `/rummage-pause [recall|index|all] [2h]` and `/rummage-resume` commands.

## 0.1.0

- First release: recall for every message a person writes through `rummage recall --hook`, the leads added as a user message right after it, a Web UI row per recall (leads, no match, timeout, error), settings for sources, budgets and timeout.
