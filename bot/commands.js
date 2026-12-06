import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import { site, toTrack } from './site.js';
import {
  fmtTime, progressBar, normalize, TYPE_LABEL, truncate, tracksLabel,
} from './format.js';

const COLOR = 0xffffff;

// ---------- Definicje komend (polskie nazwy bez ogonków, opisy po polsku) ----------

export const commandData = [
  new SlashCommandBuilder()
    .setName('graj')
    .setDescription('Dodaje utwór z dyskografii do kolejki')
    .addStringOption((o) => o.setName('utwor').setDescription('Tytuł utworu (wybierz z podpowiedzi)').setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder()
    .setName('album')
    .setDescription('Dodaje całe wydanie (album, EP lub singiel) do kolejki')
    .addStringOption((o) => o.setName('wydanie').setDescription('Tytuł wydania (wybierz z podpowiedzi)').setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder()
    .setName('radio')
    .setDescription('Włącza lub wyłącza radio — losowe utwory z dyskografii, gdy kolejka jest pusta'),
  new SlashCommandBuilder().setName('pomin').setDescription('Pomija aktualny utwór'),
  new SlashCommandBuilder().setName('pauza').setDescription('Wstrzymuje albo wznawia odtwarzanie'),
  new SlashCommandBuilder().setName('stop').setDescription('Zatrzymuje muzykę, czyści kolejkę i wychodzi z kanału'),
  new SlashCommandBuilder().setName('kolejka').setDescription('Pokazuje, co gra i co będzie dalej'),
  new SlashCommandBuilder().setName('teraz').setDescription('Pokazuje aktualny utwór'),
  new SlashCommandBuilder()
    .setName('glosnosc')
    .setDescription('Ustawia głośność bota (0–100%)')
    .addIntegerOption((o) => o.setName('procent').setDescription('Głośność w procentach').setMinValue(0).setMaxValue(100)),
].map((c) => c.toJSON());

// ---------- Pomocnicze ----------

const reply = (interaction, content, { ephemeral = false, embeds } = {}) => {
  const payload = { content, embeds, flags: ephemeral ? MessageFlags.Ephemeral : undefined };
  return interaction.deferred || interaction.replied ? interaction.editReply(payload) : interaction.reply(payload);
};

const trackLine = (t) => `**${t.title}** · ${t.albumTitle} · \`${fmtTime(t.duration)}\``;

/** Embed "Teraz gra" — używany przez /teraz i przy starcie każdego utworu. */
export function nowPlayingEmbed(music, entry, { withProgress = false } = {}) {
  const t = entry.track;
  const lines = [`${t.albumTitle}`];
  if (withProgress) {
    lines.push('', `${progressBar(music.position, t.duration)}  \`${fmtTime(music.position)} / ${fmtTime(t.duration)}\``);
    if (music.paused) lines.push('⏸️ Wstrzymane');
  } else {
    lines.push(`\`${fmtTime(t.duration)}\``);
  }
  const by = entry.radio ? '📻 Radio' : entry.requestedBy ? `Dodane przez ${entry.requestedBy}` : null;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: 'Teraz gra' })
    .setTitle(t.title)
    .setDescription(lines.join('\n'));
  const footer = [by, `Głośność ${Math.round(music.volume * 100)}%`, music.radio ? 'radio włączone' : null].filter(Boolean).join(' · ');
  if (footer) embed.setFooter({ text: footer });
  return embed;
}

/**
 * Sprawdza, czy użytkownik może sterować botem: musi być na kanale głosowym,
 * a jeśli bot już gdzieś gra — na tym samym kanale.
 */
function voiceCheck(interaction, music) {
  const channel = interaction.member?.voice?.channel;
  if (!channel) return { error: 'Najpierw wejdź na kanał głosowy.' };
  if (music?.channelId && music.channelId !== channel.id) {
    return { error: `Bot gra teraz na kanale <#${music.channelId}>. Dołącz tam, żeby nim sterować.` };
  }
  const me = interaction.guild.members.me;
  const perms = channel.permissionsFor(me);
  if (!perms?.has('Connect') || !perms?.has('Speak')) {
    return { error: `Bot nie ma uprawnień „Połącz” i „Mów” na kanale <#${channel.id}>.` };
  }
  return { channel };
}

// Wartość z podpowiedzi: "t:12" / "a:3". Gdy ktoś wpisał tekst bez wyboru — szukamy po tytule.
async function resolveTrack(value) {
  const match = /^t:(\d+)$/.exec(value);
  if (match) return toTrack(await site.track(Number(match[1])));
  const res = await site.search(value);
  const hit = res.tracks[0] ?? res.lyrics?.[0];
  return hit ? toTrack(hit) : null;
}

async function resolveAlbum(value) {
  const match = /^a:(\d+)$/.exec(value);
  if (match) return site.album(Number(match[1]));
  const q = normalize(value);
  const albums = await site.albums();
  const hit = albums.find((a) => normalize(a.title) === q) ?? albums.find((a) => normalize(a.title).includes(q));
  return hit ? site.album(hit.id) : null;
}

// ---------- Podpowiedzi ----------

export async function handleAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  try {
    if (interaction.commandName === 'graj') {
      const q = String(focused.value || '').trim();
      const res = await site.search(q);
      const tracks = q ? [...res.tracks, ...(res.lyrics ?? [])] : res.popular ?? [];
      const seen = new Set();
      const choices = tracks
        .filter((t) => !seen.has(t.id) && seen.add(t.id))
        .slice(0, 25)
        .map((t) => ({ name: truncate(`${t.title} — ${t.albumTitle} · ${fmtTime(t.duration)}`, 100), value: `t:${t.id}` }));
      return interaction.respond(choices);
    }
    if (interaction.commandName === 'album') {
      const q = normalize(focused.value || '');
      const albums = await site.albums();
      const choices = albums
        .filter((a) => !q || normalize(a.title).includes(q))
        .slice(0, 25)
        .map((a) => ({
          name: truncate(`${a.title} — ${TYPE_LABEL[a.type]}${a.releaseDate ? ` · ${a.releaseDate.slice(0, 4)}` : ''} · ${tracksLabel(a.trackCount)}`, 100),
          value: `a:${a.id}`,
        }));
      return interaction.respond(choices);
    }
  } catch {
    /* strona niedostępna — pusta lista podpowiedzi */
  }
  return interaction.respond([]).catch(() => {});
}

// ---------- Obsługa komend ----------

export async function handleCommand(interaction, manager) {
  const { commandName } = interaction;
  const existing = manager.peek(interaction.guildId);

  // Komendy tylko do odczytu — działają z każdego miejsca.
  if (commandName === 'teraz') {
    if (!existing?.current) return reply(interaction, 'Teraz nic nie gra.', { ephemeral: true });
    return reply(interaction, null, { embeds: [nowPlayingEmbed(existing, existing.current, { withProgress: true })] });
  }

  if (commandName === 'kolejka') {
    if (!existing?.current && !existing?.queue.length) {
      return reply(interaction, 'Kolejka jest pusta. Dodaj coś przez `/graj` albo włącz `/radio`.', { ephemeral: true });
    }
    const upcoming = existing.queue.slice(0, 10).map((e, i) => `\`${i + 1}.\` ${trackLine(e.track)}`);
    const more = existing.queue.length - upcoming.length;
    const total = existing.queue.reduce((s, e) => s + (e.track.duration || 0), 0);
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle('Kolejka')
      .setDescription([
        existing.current ? `**Teraz gra:** ${trackLine(existing.current.track)}${existing.paused ? ' ⏸️' : ''}` : null,
        '',
        upcoming.length ? upcoming.join('\n') : '_Nic więcej w kolejce._',
        more > 0 ? `…i jeszcze ${tracksLabel(more)}` : null,
      ].filter((x) => x !== null).join('\n'))
      .setFooter({
        text: [
          existing.queue.length ? `${tracksLabel(existing.queue.length)} · ${fmtTime(total)}` : null,
          existing.radio ? '📻 Radio włączone — po kolejce grają losowe utwory' : null,
        ].filter(Boolean).join(' · ') || ' ',
      });
    return reply(interaction, null, { embeds: [embed] });
  }

  // Reszta komend steruje muzyką — trzeba być na tym samym kanale co bot.
  const check = voiceCheck(interaction, existing);
  if (check.error) return reply(interaction, check.error, { ephemeral: true });

  if (commandName === 'graj' || commandName === 'album' || commandName === 'radio') {
    await interaction.deferReply();
    const music = manager.get(interaction.guild);
    music.textChannel = interaction.channel;
    try {
      if (commandName === 'graj') {
        const track = await resolveTrack(interaction.options.getString('utwor', true));
        if (!track) return reply(interaction, 'Nie znalazłem takiego utworu. Wybierz go z podpowiedzi.');
        await music.connect(check.channel);
        const position = music.current ? music.queue.length + 1 : 0;
        music.enqueue([track], interaction.user.toString());
        return reply(interaction, position
          ? `➕ Dodano do kolejki (pozycja ${position}): ${trackLine(track)}`
          : `▶️ Gram: ${trackLine(track)}`);
      }

      if (commandName === 'album') {
        const data = await resolveAlbum(interaction.options.getString('wydanie', true));
        if (!data) return reply(interaction, 'Nie znalazłem takiego wydania. Wybierz je z podpowiedzi.');
        if (!data.tracks.length) return reply(interaction, 'To wydanie nie ma jeszcze utworów.');
        await music.connect(check.channel);
        const wasPlaying = Boolean(music.current);
        music.enqueue(data.tracks.map(toTrack), interaction.user.toString());
        const a = data.album;
        return reply(interaction, `${wasPlaying ? '➕ Dodano do kolejki' : '▶️ Gram'}: **${a.title}** (${TYPE_LABEL[a.type]}) — ${tracksLabel(data.tracks.length)}`);
      }

      // /radio — przełącznik
      if (music.radio) {
        music.setRadio(false);
        return reply(interaction, music.current
          ? '📻 Radio wyłączone. Dokończę kolejkę i to, co gra.'
          : '📻 Radio wyłączone.');
      }
      await music.connect(check.channel);
      music.setRadio(true);
      return reply(interaction, music.queue.length || music.current
        ? '📻 Radio włączone — po kolejce zagram losowe utwory z dyskografii.'
        : '📻 Radio włączone — gram losowe utwory z dyskografii.');
    } catch (err) {
      return reply(interaction, `⚠️ ${err.message}`);
    }
  }

  if (!existing?.current && commandName !== 'stop' && commandName !== 'glosnosc') {
    return reply(interaction, 'Teraz nic nie gra.', { ephemeral: true });
  }

  switch (commandName) {
    case 'pomin': {
      const skipped = existing.current.track;
      existing.skip();
      return reply(interaction, `⏭️ Pominięto: **${skipped.title}**`);
    }
    case 'pauza': {
      const state = existing.togglePause();
      return reply(interaction, state === 'paused' ? '⏸️ Wstrzymano. Użyj `/pauza` jeszcze raz, żeby wznowić.' : '▶️ Wznowiono.');
    }
    case 'stop': {
      if (!existing) return reply(interaction, 'Bot nie jest na żadnym kanale.', { ephemeral: true });
      existing.leave('stop');
      return reply(interaction, '⏹️ Zatrzymano muzykę i wyczyszczono kolejkę. Do usłyszenia!');
    }
    case 'glosnosc': {
      const percent = interaction.options.getInteger('procent');
      const music = existing ?? null;
      if (percent === null) {
        return reply(interaction, `🔊 Głośność: ${Math.round((music?.volume ?? 0.7) * 100)}%`, { ephemeral: true });
      }
      if (!music) return reply(interaction, 'Bot nie jest na żadnym kanale.', { ephemeral: true });
      music.setVolume(percent);
      return reply(interaction, `${percent === 0 ? '🔇' : percent < 50 ? '🔉' : '🔊'} Głośność: ${percent}%`);
    }
    default:
      return reply(interaction, 'Nieznana komenda.', { ephemeral: true });
  }
}
