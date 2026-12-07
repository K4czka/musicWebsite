import { spawn } from 'node:child_process';
import { Client, Events, GatewayIntentBits, ActivityType, MessageFlags } from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { config, inviteUrl } from './config.js';
import { site, ffmpegHeaders } from './site.js';
import { MusicManager } from './music.js';
import { commandData, handleCommand, handleAutocomplete, nowPlayingEmbed } from './commands.js';
import { say } from './format.js';

// ---------- Tryb sprawdzania: npm run bot:sprawdz ----------

async function selfCheck() {
  const ok = (msg) => console.log(`  ✔ ${msg}`);
  const bad = (msg) => console.log(`  ✘ ${msg}`);
  let failed = false;
  console.log('\nSprawdzam konfigurację bota…\n');

  if (config.token) ok('DISCORD_TOKEN jest ustawiony w .env');
  else {
    bad('Brak DISCORD_TOKEN w pliku .env (wklej token bota z Discord Developer Portal)');
    failed = true;
  }
  if (config.botKey) ok('BOT_API_KEY jest ustawiony (odtworzenia z bota liczą się jako „Discord”)');
  else bad('Brak BOT_API_KEY — odtworzenia z bota będą liczone jak ze strony');
  if (config.allowedGuilds.size) ok(`Bot działa tylko na serwerach: ${[...config.allowedGuilds].join(', ')}`);
  else bad('Pusta lista serwerów — bot nigdzie nie zagra. Wpisz ID swojego serwera w DISCORD_GUILD_ID albo DISCORD_ALLOWED_GUILDS');
  if (config.guildId) ok(`Komendy zarejestrują się od razu na serwerze ${config.guildId}`);
  else console.log('  • DISCORD_GUILD_ID puste — komendy globalne (mogą pojawić się dopiero po ~1 h)');

  let firstTrack = null;
  try {
    const info = await site.info();
    const albums = await site.albums();
    ok(`Strona działa: ${config.siteUrl} („${info.name}”, ${albums.length} wydań)`);
    if (albums[0]) firstTrack = (await site.album(albums[0].id)).tracks[0] ?? null;
  } catch (err) {
    bad(err.message);
    failed = true;
  }

  if (firstTrack) {
    // Dekodujemy 2 sekundy utworu przez FFmpeg — to samo, co bot robi przy graniu.
    const bytes = await new Promise((resolve) => {
      let n = 0;
      const ff = spawn(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-t', '2',
        '-headers', ffmpegHeaders(), '-i', site.streamUrl(firstTrack.id),
        '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], { windowsHide: true });
      ff.stdout.on('data', (d) => (n += d.length));
      ff.on('error', () => resolve(-1));
      ff.on('close', () => resolve(n));
    });
    if (bytes > 0) ok(`FFmpeg dekoduje muzykę ze strony („${firstTrack.title}”: ${(bytes / 1024).toFixed(0)} KB dźwięku w 2 s)`);
    else {
      bad(`FFmpeg nie zadziałał (${config.ffmpeg}). Zainstaluj FFmpeg albo ustaw FFMPEG_PATH w .env`);
      failed = true;
    }
  }

  const report = generateDependencyReport();
  const has = (name) => new RegExp(`${name}: (?!not found)`).test(report);
  if (has('opusscript') || has('@discordjs/opus')) ok('Koder Opus dostępny');
  else {
    bad('Brak kodera Opus (opusscript / @discordjs/opus)');
    failed = true;
  }
  if (/aes-256-gcm: yes/.test(report) || has('sodium-native') || has('libsodium-wrappers')) ok('Szyfrowanie głosu dostępne');
  else {
    bad('Brak biblioteki szyfrowania głosu');
    failed = true;
  }
  if (has('@snazzah/davey')) ok('Szyfrowanie end-to-end Discorda (DAVE) dostępne');

  console.log(failed ? '\nCoś wymaga poprawy (patrz ✘ wyżej).\n' : '\nWszystko gotowe. Uruchom bota: npm run bot\n');
  process.exit(failed ? 1 : 0);
}

if (process.argv.includes('--sprawdz')) {
  await selfCheck();
}

// ---------- Bot ----------

if (!config.token) {
  console.error('\nBrak DISCORD_TOKEN w pliku .env.\nInstrukcja: README.md → „Bot Discord”. Konfigurację sprawdzisz poleceniem: npm run bot:sprawdz\n');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

const send = (music, payload) => music.textChannel?.send(payload).catch(() => {});

const manager = new MusicManager({
  nowPlaying(music, entry) {
    send(music, { embeds: [nowPlayingEmbed(music, entry)] });
  },
  error(music, track, message) {
    console.warn(`[${music.guild.name}] ${track ? `„${track.title}”: ` : ''}${message}`);
    send(music, say(track ? `Nie udało się odtworzyć **${track.title}**: ${message}` : message));
  },
  left(music, reason, wasPlaying) {
    if (reason === 'idle') send(music, say('Wychodzę z kanału po 2 minutach ciszy.'));
    else if (reason === 'disconnected' && wasPlaying) send(music, say('Rozłączono mnie z kanału.'));
  },
});

client.once(Events.ClientReady, async (c) => {
  try {
    if (config.guildId) await c.application.commands.set(commandData, config.guildId);
    else await c.application.commands.set(commandData);
  } catch (err) {
    console.error('Nie udało się zarejestrować komend:', err.message);
  }
  let artist = 'muzyki';
  try {
    artist = (await site.info()).name;
  } catch {
    console.warn(`Uwaga: strona ${config.siteUrl} nie odpowiada — uruchom ją (npm start), zanim ktoś użyje /graj.`);
  }
  c.user.setActivity(artist, { type: ActivityType.Listening });
  for (const guild of c.guilds.cache.values()) await enforceGuild(guild);
  console.log(`\n  Bot działa jako ${c.user.tag}`);
  console.log(`  Strona z muzyką: ${config.siteUrl}`);
  console.log(`  Komendy: ${config.guildId ? `od razu na serwerze ${config.guildId}` : 'globalne (mogą pojawić się po ~1 h)'}`);
  console.log(`\n  Zaproś bota na serwer:\n  ${inviteUrl(c.user.id)}\n`);
});

// ---------- Prywatny bot: tylko serwery z listy w .env ----------

const isAllowedGuild = (guildId) => config.allowedGuilds.has(guildId);

async function enforceGuild(guild) {
  if (isAllowedGuild(guild.id)) return;
  if (config.allowedGuilds.size) {
    console.warn(`  Serwer spoza listy: „${guild.name}” (${guild.id}) — wychodzę.`);
    await guild.leave().catch(() => {});
  } else {
    console.warn(`  Bot jest na serwerze „${guild.name}” (ID ${guild.id}), ale lista dozwolonych serwerów jest pusta.`);
    console.warn(`  Wpisz to ID w .env (DISCORD_GUILD_ID=${guild.id}) i zrestartuj bota — do tego czasu nie wykona tam komend.`);
  }
}

// Ktoś dodał bota do nowego serwera.
client.on(Events.GuildCreate, (guild) => enforceGuild(guild));

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.inGuild()) {
    if (interaction.isRepliable()) await interaction.reply({ content: say('Komendy działają tylko na serwerze.') }).catch(() => {});
    return;
  }
  if (!isAllowedGuild(interaction.guildId)) {
    if (interaction.isAutocomplete()) return interaction.respond([]).catch(() => {});
    if (interaction.isRepliable()) {
      await interaction.reply({ content: say('Ten bot jest prywatny i nie działa na tym serwerze.'), flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return;
  }
  try {
    if (interaction.isAutocomplete()) return await handleAutocomplete(interaction);
    if (interaction.isChatInputCommand()) return await handleCommand(interaction, manager);
  } catch (err) {
    console.error(err);
    const payload = { content: say(`Coś poszło nie tak: ${err.message}`) };
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
      else await interaction.reply(payload).catch(() => {});
    }
  }
});

// Pusty kanał → pauza i wyjście po 2 min; ktoś wrócił → granie dalej.
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const music = manager.peek(newState.guild.id);
  if (!music) return;
  // Bota ktoś rozłączył ręcznie.
  if (newState.id === client.user.id && !newState.channelId) {
    if (music.connection) music.leave('disconnected');
    return;
  }
  music.checkListeners();
});

const shutdown = () => {
  for (const music of manager.guilds.values()) music.leave('shutdown');
  client.destroy().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.token).catch((err) => {
  console.error(`\nNie udało się zalogować do Discorda: ${err.message}\nSprawdź DISCORD_TOKEN w pliku .env.\n`);
  process.exit(1);
});

