# Security Policy

## Supported Versions

| Version | Supported          |
|---------|--------------------|
| 1.0.x   | :white_check_mark: |

Only the latest release gets security fixes. If you use an older one, please upgrade first.

## Reporting a Vulnerability

Please do not open a public issue for a vulnerability.

1. Write to `astro@miksoft.pro`.
2. Tell as much as you can:
   - what the vulnerability is and what it allows
   - the steps to reproduce it
   - the version you found it in
3. You get a confirmation within 48 hours.
4. A confirmed vulnerability is fixed as soon as possible and disclosed only after the fix is released.

## What to know before exposing the hub

- The hub is made for a trusted network: your home, or the uConsole's own hotspot. It speaks plain HTTP. Do not publish it on the internet.
- Requests from the uConsole itself need no password. Never put a reverse proxy in front of the hub: every visitor would become a local one.
- The API of `meshtasticd` (port 4403) has no password. `uconsole-mesh-guard.service` closes it to every other device: do not turn it off.
- The web console is a shell with `sudo`. It is off after every reboot and always asks for the password.
- Backups of the Meshtastic node (`backups/`) hold its private key and the channel keys. They are not in git: keep it so.
