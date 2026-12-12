# Codex Companion for BUSY Bar
Codex activity, usage, and context for the BUSY Bar over USB or Wi-Fi. On macOS, the companion can answer approvals and multiple-choice questions in regular Codex Desktop chats. A shared Codex App Server also supports controls for its CLI chats.

| On the Bar | What you can see or do |
| --- | --- |
| [Overview](#overview) | Follow running chats, see tool calls and steering, and switch to pending requests |
| [Usage](#usage) and [Context](#context) | Browse quota windows and reset times, or see how much of a chat’s context is in use |
| [Chats](#chats) and [Agents](#agents) | Browse named chats by project and see delegated agent activity |
| [Plan](#plan) | Check progress and browse the steps Codex reported for this turn |
| [Settings](#settings) | Pick front-display effects and alert cues, or edit the Codex model, thinking level, and speed on a shared server |
| [Codex controls](#control-a-shared-codex-chat) | Answer multiple-choice questions, review approvals, and stop a shared-server turn |
| [Browser preview](#browser-preview) | Watch both screens live and switch the front between LEDs and raw pixels |

## Run the dashboard
Connect the Bar by USB, select **APPS**, and use Node.js 24 or newer. A signed-in `codex` on `PATH` supplies account quota. The companion reads local Codex CLI and Desktop activity from `CODEX_HOME` or `~/.codex`. [BUSY HTTP API](https://docs.busy.app/bar/dev/http-api)

```sh
cd codex-companion/host
npm ci
npm start
```

The dashboard defaults to `http://10.0.4.20`. Use `npm start -- --no-sound` to mute this run, `npm start -- --device http://OTHER_ADDRESS` for a different local endpoint, or `npm start -- --preview` to inspect current observations from the terminal. Stop with `Ctrl+C` to release the display. The app yields to an active BUSY or CUSTOM timer and clears its own overlay when it observes the selector leave APPS.

## Control regular Codex Desktop chats on macOS
Quit Codex Desktop normally, then launch it from the repository root with the companion wrapper. Desktop opens your usual profile and local chats.

```sh
npm --prefix codex-companion/host run desktop
```

In a separate terminal, start the companion host and leave it running while you use the Bar. Use the Wi-Fi command in the next section if your Bar is on the network.

```sh
npm --prefix codex-companion/host start -- --control desktop
```

The launcher uses the app's bundled Codex server and forwards its protocol messages. It was checked against Desktop `26.1201.41126` and uses the bundle's `CODEX_CLI_PATH` launch override, which an app update could change. Use `npm --prefix codex-companion/host run desktop -- --app /path/to/ChatGPT.app` if yours is installed elsewhere. Launch Desktop with this command each time you want Bar controls. A regular Dock launch supports dashboard observation.

On the Bar, select **APPS**. If the companion has yet to see the mode selector, move it away from **APPS** and back. Choose your chat in **Chats**, return to **Overview**, then press **Start** when the chat has a request. For questions, the front shows the prompt and selected answer. The rear also shows the selected option’s description. Turn the wheel to browse the numbered choices, select a decision or answer, then turn through the review. On **Hold START**, hold **Start** until the progress bar fills, then release when it says **Release**. A successful reply briefly shows **Response sent** and returns to **Overview**. **Back** leaves the review, and you can still respond in Desktop. The Bar offers reviewable one-time approvals and listed answers to public questions. Handle free text, secret questions, diffs, and persistent policy changes in Desktop.

## Use the Bar over Wi-Fi
Set a local API password on the Bar and save it alone in a file owned by you with mode `0600`. Replace the example address with your Bar’s LAN address. Use `--wifi-control` to enable Codex decisions on a password-protected Bar.

```sh
npm --prefix codex-companion/host start -- --control desktop --device http://192.168.1.50 --token-file ~/.config/busy-bar/api-token --wifi-control
```

Use Wi-Fi controls on a trusted LAN because the Bar’s HTTP and WebSocket traffic is unencrypted. For dashboard observation, omit `--control desktop` and `--wifi-control`. [BUSY HTTP API](https://docs.busy.app/bar/dev/http-api)

## Control a shared Codex chat

Start the shared server, then open a CLI chat on it. Run the companion from the repository root in another terminal. Use the same `CODEX_HOME` for both clients.

```sh
codex app-server daemon start
codex --remote unix://
```

```sh
npm --prefix codex-companion/host start -- --control unix://
```

`--control` also accepts `unix:///absolute/path.sock` or a numeric loopback WebSocket such as `ws://127.0.0.1:8765`. Open the selected chat on that server before using controls. A new chat becomes selectable when its first turn writes a rollout. Shared chats use the same review and Start-hold controls as Desktop chats. [Codex App Server](https://learn.chatgpt.com/docs/app-server)

![Approval review on both displays with Hold START as the final action](screenshots/codex-control.png)

[See the request, review, hold, and acknowledgement screens](screenshots/control-flow.png) · [See shared-server settings and stop-turn review](screenshots/shared-controls.png)

| Action | Available from the Bar |
| --- | --- |
| Shell and network approval | Allow once, deny, or cancel the turn where the server offers that decision. The review shows the command and directory, or the network destination |
| File-change or permission request | Deny, or grant a reviewable network-only permission for the current turn. Review diffs, filesystem grants, and persistent policy changes in Codex |
| Questions | Pick from the offered choices for every question, then review and send the answers together. Answer free-text and secret questions in Codex |
| Model, thinking level, and speed | On **Settings → Start**, choose from the selected model’s advertised options. Changes apply to later turns |
| Interrupt | On **Overview → OK → Stop turn**, review and confirm the current turn |

You can still answer in the original client. Once that request resolves, the companion drops the pending review. Changing chats or losing the connection also invalidates a staged confirmation. [App Server approvals and user input](https://learn.chatgpt.com/docs/app-server#approvals)

## Controls

| Physical control | Action |
| --- | --- |
| Rotate the wheel | Cycle through dashboard pages. In menus, move the row highlight or change the highlighted value. In a review, move one page per turn |
| Press **Start** | On Overview, open a live request or cycle the front details. On other panes, choose a quota window or chat, inspect an agent, browse plan steps, edit the Context display, or open Settings. Inside a menu, select or confirm |
| Press the wheel (**OK**) | Open the current pane’s options. Inside a menu or picker, select or confirm |
| Press **Back** | Go back one level, discard an edit, or return to Overview from a dashboard page |
| Hold **Start** and release | Send a Codex action from its final review page |
| Move the mode selector | Select **APPS** to show the dashboard or another position to release the display to the Bar |

The strip along the bottom of the rear display marks the active dashboard pane. Dashboard pages wrap around. Menus and pickers stop at their ends. Preferences are saved in `busy-bar-settings.json` under `CODEX_HOME` or `~/.codex`.

**Settings → Menu style → Native** centers the selected row on the front between dim glimpses of its neighbors. The rear highlights the full row. Turn the wheel to move immediately, then press **Start** or **OK** to edit. The front brightens the value and dims its label, and the rear highlight moves to the value. Arrows mark the available directions. **Start** or **OK** confirms and **Back** discards the edit. The scrollbar stays visible for two seconds after movement and fades away over 350 ms. **Classic** keeps the two-line front layout, logo, eased list movement and persistent scrollbars.

![From the Settings pane into Native menu navigation, editing the status pill and returning to the dashboard](screenshots/navigation.gif)

```mermaid
flowchart LR
    APPS["APPS mode"] -->|First launch| Overview
    Overview <-->|Wheel| Usage
    Usage <-->|Wheel| Context
    Context <-->|Wheel| Chats
    Chats <-->|Wheel| Agents
    Agents <-->|Wheel| Plan
    Plan <-->|Wheel| Settings
    Settings <-->|Wheel wraps| Overview
```

```mermaid
flowchart TD
    Page["Dashboard pane · wheel moves between panes"] -->|OK| Menu["Pane options · wheel highlights rows"]
    Page -->|"Start in Settings or configured Open menu"| Menu
    Page -->|"Start on Overview"| Detail["Next front detail · rear stays on Overview"]
    Detail -->|"Back · restore Home detail"| Page
    Page -->|"Start in Overview with a live request"| Request["Requests"]
    Menu -->|Back| Page
    Menu -->|"Start or OK on a setting"| Value["Same menu · wheel changes the highlighted value"]
    Value -->|"Start or OK · apply, or Back · discard"| Menu
    Value -->|"Shared Codex setting · Start or OK"| Review["Review before saving to Codex"]
    Menu -->|"Choose quota or chat, inspect agents or browse steps"| Picker["Picker · wheel highlights vertical rows"]
    Menu -->|"Refresh quota or Next waiting"| Page
    Page -->|"Start in Usage, Chats, Agents, or Plan"| Shortcut["Pane picker · wheel highlights"]
    Page -->|"Start in Context"| DirectEdit["Token count format · wheel changes value"]
    Picker -->|"Start or OK · apply"| Menu
    Picker -->|"Back · discard highlight"| Menu
    Shortcut -->|"Last choice · apply, or Back from first level"| Page
    DirectEdit -->|"Start or OK · apply, or Back · cancel"| Page
    Page -->|"Back · dashboard navigation"| Home["Overview"]
```

```mermaid
flowchart TD
    Entry["Menu action or Start on Overview with a live request"] --> Choices["Request or setting choices · wheel highlights"]
    Entry -->|"Stop turn, or an action ready to review"| Review
    Choices -->|"Start or OK · more choices"| Choices
    Choices -->|"Start or OK · last choice"| Review["Review · wheel to read pages"]
    Review -->|"Wheel, Start, or OK advances"| Final["Final review page · Hold START"]
    Review -->|"Back · previous page or choice"| Previous["Previous page, choice, or menu"]
    Final -->|"Back · previous page or choice"| Previous
    Final -->|"Hold Start until Release"| Release["Release START"]
    Release -->|"Release within the hold window"| Ack["Codex acknowledges"]
    Release -->|"Hold expires"| Final
    Ack -->|"After a reply"| Overview
    Ack -->|"After an interrupt or setting change · Back"| Menu["Page menu"]
```

| Pane options | Available actions |
| --- | --- |
| Overview | Set the default front detail and toggle particles. When controls are connected, review requests. Shared control also offers turn interruption |
| Usage | Choose a quota window, switch the front between local time and time left, or refresh quota immediately |
| Context | Switch the front token counts between compact and exact |
| Chats | Choose Projects or Projectless, browse named chats, jump to the next waiting chat, sort by recency or chat title, or change which chats to follow |
| Agents | Inspect a delegated agent’s current tool, plan or last activity |
| Plan | Browse completed, current and pending steps for the selected chat |
| Settings | Choose the menu style, Overview Start action, motion mix, animation layers, sounds, and lights. Pick a **Test cue**, then select **Play cue** to audition it. With shared control enabled, choose Codex settings for later turns |

![Settings menu with the Test cue value highlighted for editing](screenshots/start-menu.png)

[See the options available on all seven panes](screenshots/pane-options.png)

## Screen guide

These captures use a BUSY Bar with sample chats, requests, and quota values. The front uses the browser preview’s **LEDs** rendering to show the spacing and glow of the 72 × 16 matrix. Paired captures show the color front on the left and the monochrome rear on the right. The symbols at the far right of the rear are the Bar’s system indicators. The GIFs sample the front display over Wi-Fi. The Bar plays the status animations locally at 60 fps.

### Overview

![Ended with a dated chat, still Codex logo, status pill, and two vertical meters](screenshots/overview-ended.png)

Press **Start** to cycle through Activity, Model, Usage, Context, Agents, and Chat on the front. The rear stays on the selected chat’s summary. During work, Activity shows a tool name, the latest short heading from Codex’s public activity summary, or **Thinking**. Model shows the model and effort separately. **Back**, changing panes, or selecting another chat restores the default you chose under **Overview → OK → Home detail**. Set **Settings → Overview Start → Open menu** to use Start as a menu shortcut.

**Chats → OK → Follow chats** defaults to **Auto**. Overview rotates among running chats about every eight seconds. A chat waiting for input takes priority, with live requests first. Once that request clears, Overview moves to the next waiting chat. Browsing a menu, another pane, or a request review pauses automatic switching. **Waiting only** keeps the chosen chat until another needs attention. **Manual** leaves switching to you. If the selected chat disappears, the companion falls back to a recent chat.  
Live questions and approvals take priority over cycling. **Start: view** opens a request on the Bar. **Open Codex** directs you to the owning client. The vertical meters show remaining quota, with context used as the second meter when a second quota window is unavailable.

[See all six front details with the same rear summary](screenshots/overview-details.png)

**Ended** keeps the elapsed label in place. While the unit stays in minutes or hours, the changing digits roll up over half a second. After 24 hours, the label shows the activity date in local time, with the year included for dates from a previous calendar year.

![Ended rolling from 9m to 10m, followed by a dated older chat](screenshots/ended-age.gif)

Choose **Settings → Status effect** for **Scramble** (default), **Color sweep**, **Soft settle**, **Pixel reveal**, or **Instant**. The chosen effect applies when the Overview title changes. Question and approval actions appear immediately below the title.

![Four configurable title effects captured together](screenshots/status-effects.gif)

[See all four effects on Question, Approval, and Stopped](screenshots/status-attention.gif)

**Settings → Status pill → By status** selects a background for each state. Working uses layered blue waves, Tool writes teal lines with a white cursor and scrolls them upward, Steered shows a cyan sheen, Question breathes amber, and Approval moves red light along the edges. Stopped slows to an amber resting state and Error pulses red once. Idle and Stale use steady muted edges. **Ended sweep** is on by default. It runs one green pass across the pill when the visible chat finishes, or above the title when pills are off. Saved settings take precedence over defaults.

![By status backgrounds on the ten Overview states, with Ended sweep enabled](screenshots/by-status.gif)

**By status** is the default when no pill preference has been saved. You can also select **Waves**, **Edge lights**, **Code lines**, **Flowing sheen**, **Soft glow**, or **Off** independently of the title effect. The five individual styles loop for Working, Tool, Steered, Question, and Approval, then settle for other states. A saved Traveling rim setting now uses Edge lights. Code lines uses 128 generated rows with varied indentation, lengths and gaps. Each activation picks a starting point at random. The 64-second loop runs on the Bar.

![Five selectable pill styles and Off on Working](screenshots/pill-styles.gif)

[Compare the Code lines animation in the Tool and Working colors](screenshots/status-pills.gif)

With **Text scroll** enabled, focused long labels wait one second before scrolling and pause for 2.5 seconds between passes. Inactive list rows stay still. When a tool finishes, its remaining name scrolls past before the next label enters.

[Watch five short calls play in order before returning to Thinking](screenshots/subtitle-handoff.gif)

On the front, green means more than 30% headroom, amber means more than 10% to 30%, and red starts at 10% quota remaining or 90% context used. Exhausted quota has an empty meter.

Overview queues short calls per chat, including those that begin and end between scans. Each label has time to settle. If five different calls finish in one burst, the Bar shows all five in order before returning to Working. A question, approval or chat switch pauses playback. The queue resumes when you return to that running chat and clears when the turn ends.  
The Desktop relay uses live App Server tool events to show activity such as **Read files**, **Search files**, or **Computer use** inside a Code Mode call. With rollout data alone, the dashboard parses literal tool calls in the cell’s JavaScript and recognizes simple helpers saved with `store` and called with `eval(load(...))`. It never runs the source. The labels describe the source, including calls inside branches. Shell execution and polling share the **Terminal** label. If the companion cannot identify a tool, it skips the wrapper and continues showing the activity heading or **Thinking**. [Codex rollout policy](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/rollout/src/policy.rs), [App Server events](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/src/bespoke_event_handling.rs)

[Compare Terminal, an activity heading, and Thinking](screenshots/activity.png)  
![Tool status with code lines, tool name, and two vertical quota meters](screenshots/overview-working.png)

These are the activity labels you can see on the front display.

![Ten front display states including Steered](screenshots/states.png)

| Label | Meaning |
| --- | --- |
| Idle | No active turn has been observed |
| Working / Tool | A turn is in progress, or Codex is running an observed tool |
| Steered | You added guidance during a running turn. The cyan status lasts about three seconds and keeps the message text private |
| Question / Approval | Codex is waiting for input. Answer or decide in Codex |
| Ended | Codex finished the turn. Check the chat for the result |
| Stopped / Error | A turn was interrupted or Codex reported an error |
| Stale | A previously active chat has had no observed activity for five minutes |

![Approval in red with Open Codex on the front and Respond in Codex on the rear](screenshots/approval.png)

![Steered on a running chat with two completed plan steps](screenshots/steered.png)
### Motion and alerts

**Settings → Motion mix** defaults to **All layers**. Set **Status pill → Off** and leave **Particles** on for the logo and particle background alone. Use **Logo animation**, **Particles**, **Status pill**, **Status effect**, **Ended sweep**, **Text scroll**, **Meter motion** and **Rolling digits** to adjust the layers independently. Choose **Instant** to skip title effects.  
**Balanced** pauses the logo and particles while a pill is visible. **Logo only** leaves the active logo animated, and **Still** disables dashboard motion. Both presets preserve your individual choices for when you switch back to All layers. The new pill styles take inspiration from the [BUSY firmware’s original animation sequences](https://github.com/busy-app/busybar-firmware/tree/dev/assets/shared/animations).

![All layers, Balanced, Logo only, Still, particles without a pill, and a still logo during a tool call](screenshots/motion-mix.png)

![Six front-screen captures showing Standard, Fast, Ultrafast, Question, Approval, and Ended in reading order](screenshots/motion.gif)

Working and Tool use horizontal particles. Standard is blue, Fast is faster and teal, and Ultrafast is fastest and violet. The dashboard uses the tier reported by Codex and falls back to Standard when the tier is unknown. Question uses amber rain, Approval uses red rain, and Ended has a still background. The original patterns take inspiration from the BUSY timer and the Claude plugin’s ambient animations. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats), [Claude plugin display layout](https://github.com/nicoSWD/busybar-claude#display-layout), [Codex speed modes](https://learn.chatgpt.com/docs/agent-configuration/speed)

The selected chat’s transitions and newly observed questions or approvals in other chats can trigger sound and lights. Both are on by default and can be toggled separately in **Settings → Start**. The firmware controls the blink cadence and the Bar’s volume setting controls playback volume.

[See the six Test cue selections and LED colors](screenshots/alert-cues.png)

| Event | Light | Sound |
| --- | --- | --- |
| Question | Yellow | Two rising notes |
| Approval | Red | Two repeated notes and a higher prompt |
| Ended | Green | A three-note rising chime |
| Error | Pink | A three-note falling chime |
| Stopped | Orange | Two low, spaced notes |
| Steered | Cyan | Two short rising notes |

### Usage

![Usage with 78 percent left in the 5 hour window and 43 percent left for the week, with both reset times on the rear](screenshots/usage.png)

The front shows the selected window, remaining percentage, vertical meter and reset time. The rear shows up to two windows, or one for a weekly-only plan. Press **Start**, then turn the wheel to browse available windows, including extra model quotas. Press **OK** from the dashboard to open Usage options.

![Usage in selection mode showing an extra model quota at 24 percent remaining](screenshots/usage-extra.png)

[See local reset time, countdown, and a weekly-only plan](screenshots/usage-variants.png)

### Context

![Context at 95 percent with the partially lit meter row on the front and exact token counts on the rear](screenshots/context.png)

The meters fill as the selected chat uses its context window. Both screens show the same percentage. The front shows a vertical meter and compact or exact counts. The rear shows exact counts and sample age. Front quota and context meters ease changes in fill and color over four seconds. The top row fills from left to right, giving each meter 42 fill steps. On compaction, the front meter retracts while the dashboard waits for a new sample. The Bar plays full quota resets and context retractions locally at 60 fps. If the animation asset is unavailable, the host updates the meter instead. Turn off **Settings → Meter motion** for instant changes.

[See exact token counts](screenshots/context-exact.png) · [Watch a quota reset and a context retraction run together](screenshots/meters.gif)

### Chats

![Chats dashboard with real chat titles and per-chat statuses](screenshots/chats.png)

Press **Start**, choose **Projects** or **Projectless**, then turn the wheel through the vertical rows. **Projects** adds a project step before the chat list. Press **Start** or **OK** to open the highlighted group or confirm a chat. **Back** goes up one level and preserves the previous highlight. **OK → Next waiting** jumps to a chat that needs input. **Chat order** sorts by recency or by title.

![Group, project, project chat, and Projectless steps of the chat picker](screenshots/chat-picker.png)

```mermaid
flowchart TD
    Chats["Chats dashboard"] -->|"Start or OK → Choose chat"| Group["Choose a group"]
    Group -->|Projects| Projects["Choose project"]
    Projects -->|"Start or OK"| ProjectChats["Chats in that project"]
    Group -->|Projectless| NoProject["Projectless chats"]
    ProjectChats -->|"Start or OK · select"| Return["Return to Chats or pane options"]
    NoProject -->|"Start or OK · select"| Return
    ProjectChats -->|Back| Projects
    NoProject -->|Back| Group
    Projects -->|Back| Group
    Group -->|Back| Return
```

The host checks for new or archived chats roughly every half second. It streams each selected JSONL file from the beginning once, then reads appended records from the last complete line. A large tool result does not push an earlier plan out of view. Desktop and CLI sessions under the same `CODEX_HOME` appear together. The active control connection determines which requests can be answered on the Bar. Use **Open Codex** as a cue to respond in the owning client.  
The companion browses up to 24 recent local chats, including compressed `.jsonl.zst` rollouts under `sessions`. It reads saved names from Codex’s local state database, session index, or rollout metadata. Desktop project assignments and workspace roots determine grouping. When a chat has no project ID, the longest matching saved project root can identify its project. Explicitly projectless chats stay separate. Local CLI chats can group by working folder. Archived chats are stored separately. [Codex Usage Tool local SQLite reader](https://github.com/EDM115/codex-usage-tool/blob/master/src/sqlite.ts)

### Agents

![Agents page with three active or waiting agents out of seven, including a nested researcher](screenshots/agents.png)

The front shows how many delegated agents are active or waiting. Press **Start** to browse the list, then **Start** or **OK** to inspect an agent. The parent chat stays selected for Overview and controls. The rear shows the agent’s status, current tool and reported plan progress, or the age of its last activity. Saved names take precedence. Otherwise, `abc_123` becomes **Abc 123** and nested paths appear as **Planner/Researcher**. Internal Guardian reviews stay out of the count. [Codex 0.174.0 rollout event policy](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/rollout/src/policy.rs#L135-L176)

![Agent picker scrolled below the first four rows with the scrollbar visible](screenshots/agents-picker.png)

### Plan
![Current plan with two completed steps and the third in progress](screenshots/plan.png)  
When Codex reports a plan, Overview shows the completed count and current step. For example, **Plan 3/4** means three steps are complete and the fourth can still be in progress. Turn the wheel to **Plan** and press **Start** to browse all steps. **+** marks a completed step, **>** the current step, and **-** a pending step. Press **Back** to return to the current step. A new turn clears the previous plan. Progress comes from reported steps, so a turn without a plan shows **No steps yet**.  
[See the step browser](screenshots/plan-picker.png)
### Settings

![Settings for the selected chat with model, reasoning effort, service tier, approval policy, reviewer, permissions, and mode](screenshots/settings.png)

The front shows the model and reasoning effort. The rear also shows the service tier, approval policy and reviewer, permissions, and collaboration mode as reported by Codex. On a shared chat, press **Start** to change the model, thinking level, or speed for later turns.

[See display, animation, and alert settings](screenshots/pane-options.png) · [See shared-server choices and reviews](screenshots/shared-controls.png)

### Browser preview
Run `npm run stream` from `host/` and open [127.0.0.1:8787](http://127.0.0.1:8787) to see both screens. You can run it alongside `npm start`. The preview shows whatever the Bar is currently displaying, and closes its stream while the browser tab is hidden. Use `npm run stream -- --port 8791` for a different local port.

```sh
npm --prefix codex-companion/host run stream -- --device http://192.168.1.50 --token-file ~/.config/busy-bar/api-token
```

The front opens in **LEDs** mode, which shows a spaced matrix with rounded, glowing cells. Choose **Pixels** to see the raw front frame. Both use the same live feed.

![Browser preview in LEDs mode with the color front and monochrome rear displays](screenshots/browser-preview.png)

The preview draws at the browser’s frame cadence up to 60 fps. Firmware 1.5.1 pushes up to 10 front-screen updates per second over its status WebSocket. The preview captures the rear screen separately up to 20 times per second, with one request in flight. The logo still plays at 60 fps on the physical Bar. [Firmware screen streaming](https://github.com/busy-app/busybar-firmware/blob/2847aa03/applications/services/web_server/http_api/api_status_streaming.c)

### Logo animation and approval signals
The companion includes the [source GIF](host/assets/codex-home-hero.gif) and a [ready-to-use animation](host/assets/codex-home-hero.anim). It loads the bundled animation on startup. To use your own GIF, install FFmpeg and uv, then run `npm run logo -- path/to/logo.gif` from `host/` to create a local override at `assets/logo.anim`. The converter fits the artwork into 16×16 pixels and encodes a 60 fps loop with a single-frame `idle` section. You can also pass a `.anim` up to 16×16 pixels with `npm start -- --logo path/to/logo.anim`. The built-in still frame covers animation upload failures and files without an `idle` section. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats)

For approval alerts in local Codex clients, run `npm run -s hooks` from `host/` and merge the printed entries into your existing `hooks.json` in `CODEX_HOME`. Preserve your other handlers. Review and trust the new handlers in Desktop **Settings → Hooks** or CLI `/hooks`. The optional observer records a temporary pending flag and turn ID. **Open Codex** on Overview means the companion is observing an action that can be handled in the owning client. [Codex hooks](https://learn.chatgpt.com/docs/hooks)

## Development
Run `npm test` and `npm run typecheck` from `host/`.

The companion combines local history and quota with optional live controls. The browser preview mirrors the Bar independently.

```mermaid
flowchart LR
    History["Codex rollouts and local chat metadata"] --> Host["Companion host"]
    Quota["Codex account quota"] --> Host
    Desktop["Desktop relay · requests, tools and plans"] <-->|Optional| Host
    Shared["Shared App Server · requests, plans and settings"] <-->|Optional| Host
    Host <-->|"USB or Wi-Fi · screen output and physical inputs"| Bar["BUSY Bar"]
    Bar -->|"Front WebSocket and rear screen polling"| Preview["Local browser preview"]
```

The dashboard was tested on macOS with BUSY Bar firmware 1.5.1 over USB and Wi-Fi. Desktop control uses the macOS launcher. Windows 11 ARM64 passed a smoke test with a simulated device and still needs a physical Bar test.
