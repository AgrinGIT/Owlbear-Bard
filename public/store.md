---
title: Owlbear Bard
description: Build layered sound scenes and play synchronized music and ambience for everyone in your Owlbear Rodeo room.
author: Marevo
image: http://localhost:5173/store-hero.svg
icon: http://localhost:5173/icon.svg
tags:
  - audio
manifest: http://localhost:5173/manifest.json
learn-more: http://localhost:5173/about.html
---

# Owlbear Bard

Development draft for localhost only. Based on Ambient Forge by Marevo (MIT). Review the YouTube player requirements before release.

Owlbear Bard is a sound scene mixer for Owlbear Rodeo. Organize music, ambience, voices, and effects into folders, combine multiple tracks in one scene, and keep playback synchronized with your table.

![Owlbear Bard mixer illustration](/store-hero.svg)

## Features

- Layer multiple audio tracks in a single sound scene.
- Organize scenes into colored folders with custom emoji icons.
- Play direct MP3, OGG, WAV, and YouTube sources.
- Adjust master, scene, and individual track volume.
- Pause and resume without restarting the scene.
- Configure looping, randomized repeat delays, fade in, and fade out.
- Broadcast playback to everyone or limit playback to GMs.
- Let every player set their own local listening volume.
- Import and export complete Owlbear Bard libraries as `.obard` files.
- Import Ambient Forge `.aforge` backups and compatible Djinni libraries. Import replaces your library.
- Keep direct audio playing while the extension popover is closed.

## Getting started

1. Add Owlbear Bard to your Owlbear Rodeo room.
2. Open the extension and select **Enable audio** once.
3. Create a folder, then create your first sound scene.
4. Add one or more audio sources and configure their volume and playback options.
5. Choose **Everyone** to synchronize the scene with the room, or **Only me** for GM playback. Both modes share scene URLs with the room.
6. Press the play button on a scene card.

Browsers require a user interaction before allowing reliable audio playback, so each listener should press **Enable audio** after joining the room.

## Saving and backups

Your library is saved automatically in the browser. Use **Export** to create a portable `.obard` backup before clearing browser data or moving to another device. Use **Import** to restore that backup later.

## Support

For help, bug reports, or feature requests, open an issue in the [Owlbear Bard repository](https://github.com/AgrinGIT/Owlbear-Bard/issues).
