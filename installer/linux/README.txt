NimbleWrite {{version}} for Linux ({{arch}})
====================================

An AI writing assistant that runs on NVIDIA NIM models. This package installs the NimbleWrite editor, which opens in
your web browser and runs on this computer. Node.js is included, so there's nothing else to install first.

Install
-------
  ./install.sh                 for you only, no admin rights needed (into ~/.local/lib/nimblewrite)
  sudo ./install.sh --system   for everyone on this computer (into /opt/nimblewrite)

Then open NimbleWrite from your app menu, or run: nimblewrite

On first run, add your NVIDIA API key in Settings -> NVIDIA API key (you can create one for free at
https://build.nvidia.com). NimbleWrite tests it with NVIDIA, then saves it in ~/.config/NimbleWrite/nvidia.key, which
only your account can read. Without a key, the built-in spelling and grammar rules still work.

Using it
--------
  nimblewrite             start NimbleWrite and open the editor
  nimblewrite --status    is it running, and is a key saved?
  nimblewrite --stop      stop it (it also stops by itself 20 minutes after you close the editor)

Your documents and settings are kept in ~/.local/share/NimbleWrite, and the log in ~/.local/state/NimbleWrite. The
server only accepts connections from this computer (127.0.0.1, port 4317; set NIMBLEWRITE_PORT to use another).

Upgrade and uninstall
---------------------
Run a newer package's install.sh the same way: it replaces the program and keeps your documents, settings and key.
To remove NimbleWrite, run:  nimblewrite --uninstall   (add --purge to delete your documents too, --keep-data to keep
them without being asked). For an all-users copy:  sudo /opt/nimblewrite/install.sh --uninstall --system

Needs a 64-bit Linux with glibc 2.28 or later (most distributions since 2019; Alpine/musl isn't supported) and a web
browser. The Windows desktop companion, which checks text in other apps, is Windows-only.

Licences: app/licenses/ (NimbleWrite is MIT; THIRD-PARTY-NOTICES.txt lists Node.js and every bundled package).
