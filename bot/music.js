import { spawn } from 'node:child_process';
import {
  joinVoiceChannel, createAudioPlayer, createAudioResource, entersState,
  AudioPlayerStatus, VoiceConnectionStatus, StreamType, NoSubscriberBehavior,
} from '@discordjs/voice';
import { config } from './config.js';
import { site, ffmpegHeaders } from './site.js';

/**
 * Muzyka na jednym serwerze Discord: połączenie z kanałem głosowym, kolejka,
 * tryb radio (losowe utwory z dyskografii), głośność i automatyczne wyjście po ciszy.
 */
export class GuildMusic {
  constructor(guild, events) {
    this.guild = guild;
    this.events = events; // { nowPlaying(music, entry), error(music, track, message), left(music, reason) }
    this.queue = [];
    this.current = null; // { track, resource, ffmpeg, requestedBy, radio, reported }
    this.radio = false;
    this.radioBag = [];
    this.volume = 0.7;
    this.connection = null;
    this.textChannel = null; // gdzie pisać "Teraz gra"
    this.idleTimer = null;
    this.pausedBecauseAlone = false;
    this.failures = 0; // utwory z rzędu, które nie dały się odtworzyć

    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.player.on(AudioPlayerStatus.Idle, () => {
      const cur = this.current;
      if (!cur) return;
      // Utwór skończył się po < 1,5 s (i nie był pominięty) = nie dało się go odtworzyć.
      if (!cur.skipped && cur.resource.playbackDuration < 1500) this.failures += 1;
      else this.failures = 0;
      if (this.failures >= 3) {
        this.events.error(this, null, 'Trzy utwory z rzędu nie dały się odtworzyć, więc się zatrzymuję. Sprawdź, czy strona działa.');
        this.leave('error');
        return;
      }
      this.playNext();
    });
    this.player.on('error', (err) => {
      const track = this.current?.track;
      this.events.error(this, track, err.message);
    });
    // Odsłuch liczy się po 30 s grania (albo 80% krótszego utworu) — jak na stronie.
    this.reportTimer = setInterval(() => this.maybeReportPlay(), 2000);
  }

  get channelId() {
    return this.connection?.joinConfig.channelId ?? null;
  }

  get channel() {
    return this.channelId ? this.guild.channels.cache.get(this.channelId) : null;
  }

  get position() {
    return this.current ? this.current.resource.playbackDuration / 1000 : 0;
  }

  get paused() {
    return this.player.state.status === AudioPlayerStatus.Paused || this.player.state.status === AudioPlayerStatus.AutoPaused;
  }

  // ---------- Połączenie ----------

  async connect(voiceChannel) {
    if (this.connection && this.channelId === voiceChannel.id) return;
    this.connection?.destroy();
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    this.connection = connection;
    connection.subscribe(this.player);

    // Chwilowe zerwanie (np. przeniesienie bota) — próbujemy wrócić, inaczej sprzątamy.
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        if (this.connection === connection) this.leave('disconnected');
      }
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      this.leave('error');
      throw new Error('Nie udało się połączyć z kanałem głosowym. Sprawdź, czy bot ma uprawnienia „Połącz” i „Mów”.');
    }
  }

  // ---------- Kolejka ----------

  enqueue(tracks, requestedBy) {
    this.queue.push(...tracks.map((track) => ({ track, requestedBy })));
    if (!this.current) this.playNext();
  }

  async playNext() {
    this.cancelIdle();
    let entry = this.queue.shift();
    if (!entry && this.radio) entry = await this.nextRadioEntry();
    if (!entry) {
      this.stopFfmpeg();
      this.current = null;
      this.startIdle();
      return;
    }
    this.start(entry);
  }

  start({ track, requestedBy, radio = false }) {
    this.stopFfmpeg();
    // FFmpeg pobiera utwór z API strony i oddaje surowe PCM 48 kHz stereo; Opus koduje biblioteka głosowa.
    const ffmpeg = spawn(config.ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      // Strona jest prywatna — FFmpeg też musi pokazać klucz bota.
      '-headers', ffmpegHeaders(),
      '-i', site.streamUrl(track.id),
      '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const resource = createAudioResource(ffmpeg.stdout, { inputType: StreamType.Raw, inlineVolume: true, metadata: track });
    resource.volume.setVolumeLogarithmic(this.volume);
    const entry = { track, resource, ffmpeg, requestedBy, radio, reported: false, skipped: false, stopped: false };

    let stderr = '';
    ffmpeg.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-500);
    });
    ffmpeg.on('error', (err) => this.events.error(this, track, `FFmpeg: ${err.message}`));
    ffmpeg.on('close', (code) => {
      // Przy pominięciu/zatrzymaniu strumień jest zamykany celowo — FFmpeg kończy się wtedy
      // błędem zapisu, ale to nie jest awaria i nie zgłaszamy jej.
      if (code && !entry.skipped && !entry.stopped) {
        this.events.error(this, track, stderr.trim() || `FFmpeg zakończył się kodem ${code}`);
      }
    });

    this.current = entry;
    this.player.play(resource);
    this.events.nowPlaying(this, entry);
  }

  stopFfmpeg() {
    const cur = this.current;
    if (!cur) return;
    cur.stopped = true;
    if (cur.ffmpeg.exitCode === null) cur.ffmpeg.kill('SIGKILL');
  }

  skip() {
    // Zatrzymanie zasobu wywoła stan Idle → playNext().
    if (this.current) this.current.skipped = true;
    this.player.stop(true);
  }

  togglePause() {
    if (!this.current) return null;
    if (this.paused) {
      this.player.unpause();
      return 'resumed';
    }
    this.player.pause(true);
    return 'paused';
  }

  setVolume(percent) {
    this.volume = Math.min(1, Math.max(0, percent / 100));
    this.current?.resource.volume?.setVolumeLogarithmic(this.volume);
  }

  // ---------- Radio: losowe utwory z dyskografii ----------

  async nextRadioEntry() {
    if (!this.radioBag.length) {
      try {
        const all = await site.allTracks();
        // Wymieszaj całą dyskografię; każdy utwór raz, zanim coś się powtórzy.
        this.radioBag = all
          .filter((t) => t.id !== this.current?.track.id)
          .map((t) => [Math.random(), t])
          .sort((a, b) => a[0] - b[0])
          .map(([, t]) => t);
      } catch (err) {
        this.events.error(this, null, err.message);
        return null;
      }
    }
    const track = this.radioBag.shift();
    return track ? { track, requestedBy: null, radio: true } : null;
  }

  setRadio(on) {
    this.radio = on;
    if (on) this.radioBag = [];
    if (on && !this.current) this.playNext();
  }

  // ---------- Liczenie odsłuchów ----------

  maybeReportPlay() {
    const cur = this.current;
    if (!cur || cur.reported || this.paused) return;
    const threshold = Math.min(30, (cur.track.duration || 30) * 0.8);
    if (this.position >= threshold) {
      cur.reported = true;
      site.reportPlay(cur.track.id, this.guild.id);
    }
  }

  // ---------- Pusty kanał i wyjście po ciszy ----------

  /** Wołane przy każdej zmianie na kanałach głosowych serwera. */
  checkListeners() {
    const channel = this.channel;
    if (!channel) return;
    const listeners = channel.members.filter((m) => !m.user.bot).size;
    if (listeners === 0) {
      // Nikt nie słucha — pauza i odliczanie do wyjścia.
      if (this.current && !this.paused) {
        this.player.pause(true);
        this.pausedBecauseAlone = true;
      }
      this.startIdle();
    } else {
      if (this.pausedBecauseAlone) {
        this.player.unpause();
        this.pausedBecauseAlone = false;
      }
      if (this.current) this.cancelIdle();
    }
  }

  startIdle() {
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => this.leave('idle'), config.idleMs);
  }

  cancelIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  leave(reason = 'stop') {
    this.cancelIdle();
    clearInterval(this.reportTimer);
    this.queue = [];
    this.radio = false;
    const hadCurrent = this.current;
    this.stopFfmpeg();
    this.current = null;
    this.player.stop(true);
    const connection = this.connection;
    this.connection = null;
    try {
      connection?.destroy();
    } catch {
      /* już zniszczone */
    }
    this.events.left(this, reason, Boolean(hadCurrent));
  }
}

/** Jeden GuildMusic na serwer Discord. */
export class MusicManager {
  constructor(events) {
    this.events = events;
    this.guilds = new Map();
  }

  get(guild) {
    let music = this.guilds.get(guild.id);
    if (!music) {
      music = new GuildMusic(guild, {
        ...this.events,
        left: (m, reason, wasPlaying) => {
          this.guilds.delete(guild.id);
          this.events.left(m, reason, wasPlaying);
        },
      });
      this.guilds.set(guild.id, music);
    }
    return music;
  }

  peek(guildId) {
    return this.guilds.get(guildId) ?? null;
  }
}
