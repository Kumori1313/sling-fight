# Sling Fight

Sling Fight is an original third-person browser fighter set in a 49-block city district. Swing from rooftops on elastic tethers, zip to buildings, and fight in the air. Online free-for-all supports two to seven players. Solo play offers one to six opponents or unrestricted free roam.

## Run locally

Use Node 22.12 or later and a WebGL 2 desktop browser.

```sh
npm ci
npm run dev
```

Open [Sling Fight](http://127.0.0.1:5183/sling-fight/). Solo play runs without an account or backend. Click the arena to capture the mouse. If the browser releases or blocks capture, move the mouse within the arena to aim. Hold the cursor near either side to keep turning, or press P to retry capture. Use Escape or the Menu button to pause.

The game also supports standard-mapped controllers. Press a button with the game tab focused to connect.

Choose **Training** to practice against a dummy and a nearby wall. The sparring bot starts when you approach or hit it. The training HUD shows last-hit damage, total damage, combo count, and the current target's web stacks. Use **Pause → Reset training** to reset the setup.

| Action | Keyboard and mouse | Xbox / PlayStation |
| --- | --- | --- |
| Move and aim | WASD and mouse or arrow keys | Left and right sticks |
| Web swing | Hold Space in the air | Hold RT / R2 |
| Jump or charge a launch from a rooftop perch | Space | A / Cross |
| Zip to the building under the crosshair | R | LB / L1 |
| Dodge or air dash | Tap Shift | Tap B / Circle |
| Air dive and slide | Hold Shift in the air | Hold B / Circle in the air |
| Damage combo or aerial launch | Tap or hold left click | Tap or hold X / Square |
| Zip to an opponent or pull them in | Tap or hold right click | Tap or hold Y / Triangle |
| Web Shooter | Q | RB / R1 |
| Toggle target lock | T | Click right stick (R3) |
| Switch locked target left or right | Z / X | Flick right stick left / right |
| View the scoreboard | Hold Tab | View / Create |
| Pause or resume | Escape | Menu / Options |
| Navigate menus | Tab and Enter | D-pad, A / Cross to select, B / Circle to go back |

Open **Pause → Combo Sheet** for attack sequences. Remap keyboard, mouse, and controller buttons in **Pause → Settings → Rebind controls**. Five Web Shooter hits wrap an opponent. Double-tap Web Pull while locked on to a wrapped opponent to slam them.

Rounds last five minutes or until a player reaches 15 eliminations. Tied leaders share the win. The room creator runs the online simulation, so leave the host tab open through the round. Direct WebRTC is preferred. Connections that need Supabase relay receive fewer updates, with immediate local movement prediction on both paths.

## Game Hub

Copy [.env.example](.env.example) to `.env.local` and supply the same local Supabase URL and publishable key as Game Hub. Game Hub owns the migration and rollout flags. Its [Sling Fight integration guide](https://github.com/Kumori1313/game-hub/blob/main/docs/sling-fight.md) documents local activation and same-origin testing.

For a fast solo check, run `npm test`, `npm run build`, and `npm run test:e2e`. The browser suite exercises seven seats and direct, mixed, and full relay matches when run with `SLING_ONLINE_TESTS=true` against an enabled local Game Hub build. Set `E2E_BASE_URL=http://127.0.0.1:4175` when using Game Hub's shared-origin test server.

## Models and simulation

The original GLB fighter and rooftop beacon ship with the game. The fighter has articulated parts animated by gameplay. Re-export either asset with `blender -b -noaudio -t 2 --python scripts/build-models.py`. Building geometry, conservative colliders, anchors, and spawn points share a city definition. Models can change independently of the fixed-step Rapier simulation. The renderer, bot controller, and networking each have their own modules.
