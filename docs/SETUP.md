# Setting up a new SD card

From a blank card to the working hub: the hub, the Meshtastic node, GPS, NOAA, the desktop widget and the desktop icons. About 30 minutes, most of it writing the image.

## 1. Image

1. Write any Raspberry Pi OS **Bookworm** image made for the uConsole, for example Rex's image from the forum thread [Bookworm 6.12.y for the uConsole and DevTerm](https://forum.clockworkpi.com/t/bookworm-6-12-y-for-the-uconsole-and-devterm/15847). Check the checksum after downloading.
2. On first boot:
   - a user of your own (`<user>` below);
   - Wi-Fi;
   - a host name (`<host>` below): `sudo hostnamectl set-hostname <host>`;
   - SSH on: `sudo systemctl enable --now ssh`;
   - desktop auto login (Raspberry Pi Configuration > System > Auto login): the widget lives in the desktop session.

## 2. Access from your computer

```sh
ssh-copy-id <user>@<host>.local
ssh <user>@<host>.local 'sudo -n true && echo sudo ok'
```

After a new image on the same device the host key changes: `ssh-keygen -R <host>.local` once.

If `sudo ok` is not printed, allow sudo without a password:

```sh
ssh -t <user>@<host>.local 'echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/010_nopasswd'
```

The scripts in `deploy/` take the address from `HOST`. Without it they use `uconsole`: an alias of that name in `~/.ssh/config` saves typing it.

```sh
export HOST=<user>@<host>.local
```

## 3. Deploy

```sh
deploy/deploy.sh
```

On a new card it also installs what the hub needs: the Meshtastic repository, `meshtasticd` with the LoRa config of the HackerGadgets board (`deploy/meshtastic/config.yaml`), SPI1 for the LoRa radio (`dtoverlay=spi1-1cs` in `config.txt`, after a reboot), `gpsd` on `/dev/ttyS0` in read-only mode (`-b`: gpsd 3.22 otherwise switches the receiver to UBX and the position freezes), `rtl-sdr` with a blacklist that keeps the TV driver off the SDR dongle, `rtl-433` (Sensors), `multimon-ng`, the sonde decoders (Sondes: built from the sources of `github.com/rs1729/RS` into `/usr/local/lib/uconsole-hub/sonde`, needs internet once), the fonts. It prints the **new hub password** once: save it (change: `ssh -t $HOST sudo /opt/uconsole-hub/deploy/set-password.sh`).

Then reboot once: `ssh $HOST sudo reboot` (frees the serial port for the GPS, starts the widget and the background browser).

## 4. Meshtastic settings

A new node: open Mesh > Settings in the hub, set the LoRa region (the radio is silent without it), a name and the channels.

A node you had before: restore the last backup (owner, channels with keys, all settings, the node's key pair):

```sh
deploy/mesh-restore.sh backups/meshtastic-<date>.yaml
```

Make a backup after changing the node settings:

```sh
deploy/mesh-backup.sh
```

Backups are in `backups/` on your computer, out of git: they hold the private key and channel keys. Keep a second copy elsewhere.

## 5. Check

- `http://<host>.local` opens the hub, Overview shows the battery and services.
- Mesh shows your node and new messages arrive.
- The desktop has the look saved in the repo (dark theme, icons, Inter, the panel's widgets, wallpaper, places of the icons). It is applied once; what was there before is in `~/.local/share/uconsole-hub/look-backup`.
- On the uConsole: the widget in the top right corner, the section icons on the desktop (Mesh, NOAA, ADS-B, SDR, Sensors, Local AI, Map, GPS, Journal) open their sections in under a second, the hub button on the top panel.
- Overview > GPS card: set the location again if there is no GPS fix (it is not backed up). Track settings, Hazards from the internet (Settings) and the ADS-B databases (ADS-B > Settings) are set again too.
- Maps: download the offline regions again if needed.

## Not covered

The ADS-B decoder (readsb, built from source with the wiedehopf install script), Local AI (Ollama) and the desktop SDR apps are not installed by the deploy. The hub lists them, but they do not start until installed. How they were set up is in `docs/notes/` and `docs/DEVICE-CHANGES.md`. The ADS-B section itself (logger, map, history) comes with the deploy: it only needs readsb; its offline databases are downloaded again from ADS-B > Settings. The SDR receiver and Sensors come with the deploy too (`rtl_tcp` from the `rtl-sdr` package, numpy from the hub's venv, `rtl-433`).
