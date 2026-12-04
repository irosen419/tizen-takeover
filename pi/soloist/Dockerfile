# A small Debian trixie box (glibc 2.41) for Spotify Soloist. The Pi runs
# Debian 12 (glibc 2.36) and Soloist needs glibc 2.38 or newer, so it runs in
# here instead. Only the libraries live in the image: the Soloist program, its
# sign-in and cache stay in your home folder and are mounted in by
# soloist.sh run, so the weekly update still just swaps one file.
# Built by ./hub soloist setup as the image home-hub-soloist.
FROM debian:trixie-slim

# libpipewire + its modules for PipeWire, libpulse0 for PulseAudio
# (pipewire-pulse on the Pi), ca-certificates for Spotify's servers.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates libpulse0 \
      libpipewire-0.3-0t64 libpipewire-0.3-modules libspa-0.2-modules \
 && rm -rf /var/lib/apt/lists/*
