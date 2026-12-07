# Codex Companion for BUSY Bar
Codex activity, usage, and context for the BUSY Bar over USB or Wi-Fi. On macOS, the companion can answer approvals and multiple-choice questions in regular Codex Desktop chats. A shared Codex App Server also supports controls for its CLI chats.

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

| Action | Available from the Bar |
| --- | --- |
| Shell and network approval | Allow once, deny, or cancel the turn where the server offers that decision. The review shows the command and directory, or the network destination |
| File-change or permission request | Deny, or grant a reviewable network-only permission for the current turn. Review diffs, filesystem grants, and persistent policy changes in Codex |
| Questions | Pick from the offered choices for every question, then review and send the answers together. Answer free-text and secret questions in Codex |
| Model, thinking level, and speed | On **Settings → Start**, choose from the selected model’s advertised options. Changes apply to later turns |
| Interrupt | On **Overview → Start → Stop turn**, review and confirm the current turn |

You can still answer in the original client. Once that request resolves, the companion drops the pending review. Changing chats or losing the connection also invalidates a staged confirmation. [App Server approvals and user input](https://learn.chatgpt.com/docs/app-server#approvals)

## Controls

| Physical control | Action |
| --- | --- |
| Rotate the wheel | Cycle through Overview → Usage → Context → Chats → Agents → Settings. In a menu, move among options. In a review, turn one step to read the next page |
| Press the wheel (**OK**) | Use the secondary shortcut to choose chats, quota windows, or agents, or select a highlighted menu option |
| Press **Back** | Close a review or menu, or cancel a chat or quota selection. In page navigation, return to Overview |
| Press **Start** | Open the page menu or pending requests, select the highlighted option, or confirm a chat or quota selection |
| Hold **Start** and release | Send a Codex action from its final review page |
| Move the mode selector | Select **APPS** to show the dashboard or another position to release the display to the Bar |

When choosing a quota window or chat, the front shows `>` beside the reset time or project name. Menu preferences are saved in `busy-bar-settings.json` under `CODEX_HOME` or `~/.codex`.

| Start menu | Options |
| --- | --- |
| Overview | Show activity, the model, or numeric usage under the status. Toggle the background. When controls are connected, review requests. Shared control also offers turn interruption |
| Usage | Choose a quota window, switch the front between local time and time left, or refresh quota immediately |
| Context | Switch the front token counts between compact and exact |
| Chats | Choose a chat, jump to the next waiting chat, or sort by recent activity or project name |
| Agents | Browse the selected chat’s delegated agents |
| Settings | Toggle sounds, lights, text scrolling, or the background. Select **Play cue** to audition a sound and light combination. With shared control enabled, choose Codex settings for later turns |

![Settings Start menu with the Ended test cue selected above Play cue](screenshots/start-menu.png)

## Screen guide

These are captures from a BUSY Bar running firmware 1.5.1 with sample chats and quota values. Each pair shows the color front display on the left and the monochrome rear display on the right. The symbols at the far right of the rear display are the Bar’s system indicators. The Codex logo appears on every page. The optional animation loops during **Working** and **Tool** and holds on its still frame in other states, including **Ended**. Text that exceeds its allotted width scrolls on the Bar.

### Overview

![Ended with the still Codex logo, activity age, two vertical meters, and chat details on the rear](screenshots/overview-ended.png)

The front shows the status and current tool, model and effort, or time since activity. Model labels look like `6.2-sol·xhigh`. Use **Start → Home detail** to show the model or numeric usage. Questions and approvals show **Start: requests** when the Bar can answer them and **Open Codex** otherwise. The vertical meters show remaining quota, with context used as the second meter when a second quota window is unavailable. The rear shows the project, status, tool activity and full model name.

On Overview, ordinary status changes shuffle the title letters briefly. A changed subtitle fades between labels, while unchanged scrolling text keeps moving during status updates.

On the front, green means more than 30% headroom, amber means more than 10% to 30%, and red starts at 10% quota remaining or 90% context used. Exhausted quota has an empty meter.

The Desktop relay uses live App Server tool events to show activity such as **Read files**, **Search files**, or **Computer use** inside a Code Mode call. With rollout data alone, the dashboard parses the cell's JavaScript for literal tool calls and shows their names. The labels describe the source, including calls inside branches. For computed names or cells without identifiable calls, the dashboard shows **Code Mode**. [Codex rollout policy](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/rollout/src/policy.rs), [App Server events](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/src/bespoke_event_handling.rs)

![Tool status with a compact model label, animated Codex logo, and two vertical quota meters](screenshots/overview-working.png)

These are the activity labels you can see on the front display.

![Nine front display states: Idle, Working, Tool, Question, Approval, Ended, Stopped, Error, and Stale](screenshots/states.png)

| Label | Meaning |
| --- | --- |
| Idle | No active turn has been observed |
| Working / Tool | A turn is in progress, or Codex is running an observed tool |
| Question / Approval | Codex is waiting for input. Answer or decide in Codex |
| Ended | Codex finished the turn. Check the chat for the result |
| Stopped / Error | A turn was interrupted or Codex reported an error |
| Stale | A previously active chat has had no observed activity for five minutes |

![Approval in red with Open Codex on the front and Respond in Codex on the rear](screenshots/approval.png)

### Motion and alerts

![Six front-screen captures showing Standard, Fast, Ultrafast, Question, Approval, and Ended in reading order](screenshots/motion.gif)

Working and Tool use horizontal particles. Standard is blue, Fast is faster and teal, and Ultrafast is fastest and violet. The dashboard uses the tier reported by Codex and falls back to Standard when the tier is unknown. Question uses amber rain, Approval uses red rain, and Ended has a still background. The original patterns take inspiration from the BUSY timer and the Claude plugin’s ambient animations. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats), [Claude plugin display layout](https://github.com/nicoSWD/busybar-claude#display-layout), [Codex speed modes](https://learn.chatgpt.com/docs/agent-configuration/speed)

The selected chat’s transitions and newly observed questions or approvals in other chats can trigger sound and lights. Both are on by default and can be toggled separately in **Settings → Start**. The firmware controls the blink cadence and the Bar’s volume setting controls playback volume.

| Event | Light | Sound |
| --- | --- | --- |
| Question | Yellow | Two rising notes |
| Approval | Red | Two repeated notes and a higher prompt |
| Ended | Green | A three-note rising chime |
| Error | Pink | A three-note falling chime |
| Stopped | Orange | Two low, spaced notes |

### Usage

![Usage with 78 percent left in the 5 hour window and 43 percent left for the week, with both reset times on the rear](screenshots/usage.png)

The front shows the selected window, remaining percentage, vertical meter and reset time. The rear shows up to two windows, or one for a weekly-only plan. Press **OK** and turn the wheel to choose a window or browse extra model quotas when available.

![Usage in selection mode showing an extra model quota at 24 percent remaining](screenshots/usage-extra.png)

### Context

![Context at 66 percent with 172,032 of 262,144 tokens used and the sample age on the rear](screenshots/context.png)

The meters fill as the selected chat uses its context window. The front shows a vertical meter, percentage used and compact or exact counts. The rear shows exact counts and sample age. On compaction, the front meter retracts while the dashboard waits for a new sample. Front quota and context meters animate changes in fill and color.

### Chats

![Chats in selection mode with one running and one waiting chat shown on the rear](screenshots/chats.png)

Browse up to 24 recent chats, four per rear page. The rear shows running and waiting counts and **Start → Next waiting** jumps to a chat that needs input.

### Agents

![Agents page with two active and four observed agents, including a nested researcher](screenshots/agents.png)

The front shows the active-to-observed count for the selected chat. Use **OK** and the wheel to browse agent names. The rear shows running, waiting, ended, stopped, error, or older observations and the current tool where reported. Nested agents appear as `parent/child`. Internal Guardian reviews stay out of the delegated agent count. Progress comes from observed lifecycle and tool events. [Codex 0.174.0 rollout event policy](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/rollout/src/policy.rs#L135-L176)

### Settings

![Settings for the selected chat with model, reasoning effort, service tier, approval policy, reviewer, permissions, and mode](screenshots/settings.png)

The front shows the model and reasoning effort. The rear also shows the service tier, approval policy and reviewer, permissions, and collaboration mode as reported by Codex. On a shared chat, press **Start** to change the model, thinking level, or speed for later turns.

### Browser preview
Run `npm run stream` from `host/` and open [127.0.0.1:8787](http://127.0.0.1:8787) to see both screens. You can run it alongside `npm start`. The preview shows whatever the Bar is currently displaying, and closes its stream while the browser tab is hidden. Use `npm run stream -- --port 8791` for a different local port.

```sh
npm --prefix codex-companion/host run stream -- --device http://192.168.1.50 --token-file ~/.config/busy-bar/api-token
```

Choose **Pixels** for a sharp image of the front display or **LEDs** for a spaced matrix with rounded, glowing cells. Both use the same live frames.

The preview draws at the browser’s frame cadence up to 60 fps. Firmware 1.5.1 pushes up to 10 front-screen updates per second over its status WebSocket. The preview captures the rear screen separately up to 20 times per second, with one request in flight. The logo still plays at 60 fps on the physical Bar. [Firmware screen streaming](https://github.com/busy-app/busybar-firmware/blob/2847aa03/applications/services/web_server/http_api/api_status_streaming.c)

### Optional animation and approval signals
Overview has a built-in still frame of the Codex logo. To prepare your GIF, install FFmpeg and uv, then run `npm run logo -- path/to/logo.gif` from `host/`. The command crops the shared transparent border, sizes the artwork to fit the full 16-pixel height, and uses the firmware 1.5.1 converter to make a 60 fps loop and a single-frame `idle` section in `assets/logo.anim`. You can also pass your own `.anim` up to 16×16 pixels with `npm start -- --logo path/to/logo.anim`. The built-in frame covers animation upload failures and files without an `idle` section. Keep local artwork in the ignored assets directory unless you have distribution rights. [BUSY animation format](https://docs.busy.app/bar/dev/firmware/file-formats)

For approval alerts in local Codex clients, run `npm run -s hooks` from `host/` and merge the printed entries into your existing `hooks.json` in `CODEX_HOME`. Preserve your other handlers. Review and trust the new handlers in Desktop **Settings → Hooks** or CLI `/hooks`. The optional observer records a temporary pending flag and turn ID. **Open Codex** on Overview means the companion is observing an action that can be handled in the owning client. [Codex hooks](https://learn.chatgpt.com/docs/hooks)

## Development
Run `npm test` and `npm run typecheck` from `host/`.

The dashboard was tested on macOS with BUSY Bar firmware 1.5.1 over USB and Wi-Fi. Desktop control uses the macOS launcher. Windows 11 ARM64 passed a smoke test with a simulated device and still needs a physical Bar test.
