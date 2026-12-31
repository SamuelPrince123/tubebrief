/**
 * Local, dependency-free extractive summarizer.
 *
 * It reads the transcript, scores sentences with TF-IDF + position/title cues,
 * selects diverse key points with MMR, and builds an outline, keywords and
 * stats. It never invents facts: every summary line is taken from the script.
 * Works fully in the browser and in Node (for tests).
 */

const STOPWORDS = new Set(
  `
a about above across actually after afterwards again against all almost alone along already also although always am among amongst amount an and another any anyhow anyone anything anyway anywhere are around as at back be became because become becomes becoming been before beforehand behind being below beside besides between beyond both bottom but by call called can cannot cant co con could couldnt de did didnt do does doesnt doing done down due during each eg eight either eleven else elsewhere empty enough etc even ever every everyone everything everywhere except few fifteen fifty first five for former formerly forty found four from front full further get gets getting give given go goes going gone got gotten had has hasnt have havent having he hence her here hereafter hereby herein hereupon hers herself him himself his how however hundred i ie if in indeed into is isnt it its itself just keep keep going know last latter latterly least less ltd made make makes making many may maybe me meanwhile might mine more moreover most mostly move much must mustnt my myself name namely neither never nevertheless next nine no nobody none noone nor not nothing now nowhere of off often on once one only onto or other others otherwise our ours ourselves out over own part per perhaps please put quite rather re really same say says see seem seemed seeming seems serious several she should shouldnt show side since six sixty so some somehow someone something sometime sometimes somewhere still such take taken talk talking tell ten than that thatll thats the their theirs them themselves then thence there thereafter thereby therefore therein thereupon these they third this those though three through throughout thru thus to together too toward towards twelve twenty two under unless until up upon us use used uses using various very via want wants was wasnt way ways we well were werent what whatever when whence whenever where whereafter whereas whereby wherein whereupon wherever whether which while whither who whoever whole whom whose why will with within without wont would wouldnt yet you your yours yourself yourselves
i'm ive i'll i'd you're youve you'll you'd we're weve we'll we'd they're theyve they'll they'd he's she's it's that's there's what's who's here's don't doesnt didn't isn't aren't wasn't weren't won't wouldn't can't couldn't shouldn't haven't hasn't hadn't let's ain't gotta wanna gonna y'all
okay ok yeah yep yup kinda sorta stuff thing things lot lots bit guy guys folks hey hi hello welcome back today video videos channel episode series podcast subscribe subscribed comment comments like liked share hit bell notification sponsor sponsors sponsored patreon discount code link below description watch watching check checking let lets look looks looking see seen saw talk talked talking know knew known think thought thought think feel feels felt going go goes went come comes came coming give gives gave giving take takes taking took taken make makes making made want wanted wants need needs needed need really actually basically literally simply probably possibly perhaps maybe right exactly obviously clearly totally definitely absolutely seriously quick quickly little big good great nice cool awesome amazing interesting important new old first second third next last other another whole lot
`.split(/\s+/).filter(Boolean),
);

// A few common function words from other languages so non-English transcripts
// still produce useful keyword lists.
const EXTRA_STOPWORDS = new Set(
  `
le la les un une des du de et est en que qui dans pour pas sur au aux avec ce cette ces il elle ils elles nous vous je tu on se sa son ses mais ou donc car ne plus par comme tout tous toutes tres bien fait faire peut sont etre avoir aussi meme sans sous entre leur leurs nos vos mon ma mes ton ta tes
el los las un una unos unas de del al y es en que por para con no se su sus lo como mas pero si ya este esta estos estas entre cuando muy sin sobre tambien hay ser son fue era
der die das den dem des ein eine einen einem einer und ist im in den von zu mit sich auf fur nicht ein auch es er sie wir ihr werden wird war sind hat haben
il lo gli di a da in con su per tra fra e o non che chi cui come dove quando cosa sono essere avere molto anche questo questa questi queste
o os as um uma uns umas de do da dos das e em no na nos nas por para com sem que se nao mais mas como mas sim ja este esta estes estas entre quando muito tambem ha ser sao foi era
yang dan di ke dari untuk dengan pada ini itu adalah akan tidak bukan atau juga karena sudah telah bisa dapat ada dalam sebagai oleh seorang para kami kita mereka saya aku kamu anda dia ia nya
`.split(/\s+/).filter(Boolean),
);

const NOISE_RE = /\[(?:music|applause|laughter|cheering|silence|inaudible|singing|instrumental|sound effect|sound effects|music playing|applause and cheering)\]|\((?:music|applause|laughter|cheering|silence|inaudible|singing|instrumental)\)/gi;
const GREETING_RE = /^(?:hey|hi|hello|what's up|whats up|welcome back|good (?:morning|afternoon|evening)|how's it going|how are you)\b/i;
const PROMO_RE = /(?:subscribe|subscribed|patreon|sponsor(?:ed|s|ing)?|use (?:my |our )?code|discount code|like and (?:share|subscribe)|hit the bell|brought to you by|this video is (?:sponsored|supported))/i;
const OUTRO_RE = /^(?:thanks? (?:so much )?for watching|thank you (?:so much )?for watching|see you (?:in the next|next time)|if you enjoyed this video|don't forget to (?:like|subscribe))/i;
const CREDITS_RE = /^(?:Translator|Reviewer|Transcribed(?: and reviewed)?|Proofread(?:er)?|Subtitles?|Captions?|Sync(?:hronized)?)\s*:/i;
const CUE_RE = /\b(?:important|key|main point|remember|in summary|to summarize|the point is|the idea is|the problem is|the solution is|because|therefore|as a result|which means|means that|is defined as|is called|we call this|the reason is|what i want to (?:do|show)|in this video|the goal is|we're going to|we are going to|i'm going to show|let me show)\b/i;

const LENGTH_LIMITS = {
  concise: { tldr: 2, points: 4, chapters: 4, keywords: 8 },
  balanced: { tldr: 2, points: 6, chapters: 5, keywords: 10 },
  detailed: { tldr: 3, points: 9, chapters: 7, keywords: 12 },
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

function normalizeToken(token) {
  return token.toLowerCase().replace(/’/g, "'");
}

/** Light English stemmer. Non-Latin words are returned as-is (lowercased). */
function stem(word) {
  if (!/^[a-z]+$/.test(word) || word.length <= 3) return word;
  let w = word;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('ly') && w.length > 5) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(?:ss|us|is|as)$/.test(w) && w.length > 3) w = w.slice(0, -1);
  // running -> runn -> run, stopped -> stopp -> stop (but keep ll/ss/zz)
  if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(?:ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** Content-bearing tokens (stopwords removed) with their stems and display forms. */
function contentTokens(text) {
  const raw = String(text ?? '').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
  const out = [];
  for (const token of raw) {
    const lower = normalizeToken(token);
    if (lower.length < 2) continue;
    if (STOPWORDS.has(lower) || EXTRA_STOPWORDS.has(lower)) continue;
    // Skip bare numbers and number-led tokens such as "28x28" or "3d".
    if (/^\p{N}/u.test(lower)) continue;
    out.push({ stem: stem(lower), display: lower });
  }
  return out;
}

function uniqDisplay(displayByStem, stemValue, fallback) {
  return displayByStem.get(stemValue) ?? fallback;
}

function titleCase(term) {
  if (/^[A-Z0-9-]{2,6}$/.test(term)) return term;
  return term
    .split(' ')
    .map((part) =>
      part ? part.charAt(0).toUpperCase() + part.slice(1) : part,
    )
    .join(' ');
}

function ensureTerminal(text) {
  const t = collapse(text);
  if (!t) return t;
  return /[.!?…。！？:;]["'”’)\]]*$/.test(t) ? t : `${t}.`;
}

function polishSentence(text) {
  let t = collapse(text);
  if (!t) return t;
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return ensureTerminal(t);
}

function shortenWords(text, maxWords) {
  const words = collapse(text).split(' ');
  if (words.length <= maxWords) return text;
  return `${words.slice(0, maxWords).join(' ').replace(/[,;:.\-–—]$/, '')}…`;
}

function stripNoise(text) {
  return collapse(
    String(text ?? '')
      .replace(NOISE_RE, ' ')
      .replace(/[♪♫]+/g, ' '),
  );
}

/**
 * Turn transcript segments (or plain text) into clean, timestamped sentences.
 * @param {{start?: number, duration?: number, text: string}[]} segments
 * @param {string} plainText
 * @param {number} durationSeconds
 */
export function buildSentences(segments, plainText = '', durationSeconds = 0) {
  const sentences = [];
  const cleanSegments = (Array.isArray(segments) ? segments : [])
    .map((segment) => ({
      start: Math.max(0, Number(segment.start) || 0),
      duration: Math.max(0, Number(segment.duration) || 0),
      text: stripNoise(segment.text),
    }))
    .filter((segment) => segment.text.length > 0);

  if (cleanSegments.length > 0) {
    let buffer = [];
    let bufferStart = null;
    let lastEnd = null;

    const flush = () => {
      if (!buffer.length) return;
      const text = collapse(buffer.join(' '));
      buffer = [];
      if (!text) {
        bufferStart = null;
        return;
      }
      if (contentTokens(text).length === 0 || CREDITS_RE.test(text)) {
        bufferStart = null;
        return;
      }
      sentences.push({ text, start: bufferStart ?? 0 });
      bufferStart = null;
    };

    for (const segment of cleanSegments) {
      const gap = lastEnd === null ? 0 : segment.start - lastEnd;
      // A long pause after a reasonable amount of speech usually marks a boundary.
      if (buffer.length && gap > 1.25 && countWords(buffer.join(' ')) >= 8) flush();
      if (bufferStart === null) bufferStart = segment.start;
      buffer.push(segment.text);
      lastEnd = segment.start + segment.duration;
      const joined = buffer.join(' ');
      const endsSentence = /[.!?…。！？:;]["'”’)\]]*$/.test(joined);
      if ((endsSentence && countWords(joined) >= 2) || countWords(joined) >= 44) flush();
    }
    flush();
  } else if (plainText) {
    // No timestamps available: split the text and spread timestamps evenly.
    const pieces = String(plainText)
      .split(/(?<=[.!?…。！？])\s+/)
      .map((piece) => stripNoise(piece))
      .filter(Boolean);
    const totalWords = Math.max(1, pieces.reduce((sum, p) => sum + countWords(p), 0));
    let seenWords = 0;
    for (const piece of pieces) {
      if (contentTokens(piece).length === 0) {
        seenWords += countWords(piece);
        continue;
      }
      const start = durationSeconds > 0 ? (seenWords / totalWords) * durationSeconds : 0;
      sentences.push({ text: piece, start });
      seenWords += countWords(piece);
    }
  }

  // If a segment produced a very short opener (e.g. "Okay.") merge it forward
  // when the next sentence follows quickly, so summaries don't waste a slot.
  const merged = [];
  const FILLER_ONLY_RE = /^(?:okay|ok|right|so|yeah|yep|well|all right|alright|now|um+|uh+|hmm+)[.,!?…]*$/i;
  for (let i = 0; i < sentences.length; i += 1) {
    const current = sentences[i];
    const next = sentences[i + 1];
    if (
      next &&
      countWords(current.text) <= 2 &&
      FILLER_ONLY_RE.test(current.text.trim()) &&
      next.start - current.start < 4
    ) {
      next.text = `${current.text} ${next.text}`;
      next.start = current.start;
      continue;
    }
    merged.push(current);
  }

  return merged.map((sentence, index) => ({
    index,
    text: sentence.text,
    start: Math.max(0, sentence.start),
    words: countWords(sentence.text),
  }));
}

function emptySummary(stats = {}) {
  return {
    engine: 'local',
    tldr: 'No transcript text was available to summarize.',
    keyPoints: [],
    chapters: [],
    keywords: [],
    actionItems: [],
    audience: '',
    stats: {
      wordCount: 0,
      sentenceCount: 0,
      readingMinutes: 0,
      speakingWpm: null,
      durationSeconds: 0,
      ...stats,
    },
  };
}

/**
 * Summarize a transcript locally.
 *
 * @param {object} input
 * @param {{start?: number, duration?: number, text: string}[]} [input.segments]
 * @param {string} [input.text] Plain transcript text (fallback / convenience)
 * @param {string} [input.title] Video title, used as a relevance signal
 * @param {number} [input.duration] Video duration in seconds
 * @param {'concise'|'balanced'|'detailed'} [input.length] Summary size
 */
export function summarizeTranscript(input = {}) {
  const {
    segments = [],
    text: plainText = '',
    title = '',
    duration = 0,
    length = 'balanced',
  } = input;
  const limits = LENGTH_LIMITS[length] ?? LENGTH_LIMITS.balanced;

  const durationSeconds = Math.max(0, Number(duration) || 0);
  const sentences = buildSentences(segments, plainText, durationSeconds);
  const totalWords = countWords(plainText) || sentences.reduce((sum, s) => sum + s.words, 0);
  const lastSentence = sentences[sentences.length - 1];
  const effectiveDuration =
    durationSeconds > 0
      ? durationSeconds
      : lastSentence
        ? lastSentence.start + Math.max(1, lastSentence.words / 2.5)
        : 0;

  if (sentences.length === 0) {
    return emptySummary({ durationSeconds: effectiveDuration });
  }

  const titleTerms = new Set(contentTokens(title).map((token) => token.stem));
  const N = sentences.length;

  // --- Token statistics -------------------------------------------------
  const df = new Map();
  const tfGlobal = new Map();
  const displayByStem = new Map();

  for (const sentence of sentences) {
    const tokens = contentTokens(sentence.text);
    sentence.tokens = tokens;
    sentence.tf = new Map();
    sentence.termSet = new Set();
    for (const token of tokens) {
      sentence.tf.set(token.stem, (sentence.tf.get(token.stem) ?? 0) + 1);
      sentence.termSet.add(token.stem);
      tfGlobal.set(token.stem, (tfGlobal.get(token.stem) ?? 0) + 1);
      displayByStem.set(token.stem, token.display);
    }
    for (const term of sentence.termSet) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const idf = (term) => Math.log(1 + N / (1 + (df.get(term) ?? 0))) + 0.25;

  // --- Sentence relevance ----------------------------------------------
  for (const sentence of sentences) {
    let lexical = 0;
    for (const [term, count] of sentence.tf) {
      lexical += (1 + Math.log(count)) * idf(term);
    }

    const contentWordCount = Math.max(1, sentence.tokens.length);
    let score = lexical / Math.pow(Math.max(6, contentWordCount), 0.56);

    // Title overlap is a strong hint about what the video is actually about.
    if (titleTerms.size > 0) {
      let overlap = 0;
      for (const term of titleTerms) if (sentence.termSet.has(term)) overlap += 1;
      score *= 1 + 0.45 * (overlap / titleTerms.size);
    }

    // Position: strong opening, weaker closing (outros are usually filler).
    const relative = N > 1 ? sentence.index / (N - 1) : 0;
    if (relative <= 0.18) score *= 1.14;
    else if (relative >= 0.9) score *= 0.86;

    if (CUE_RE.test(sentence.text)) score *= 1.12;

    const wordCount = Math.max(1, sentence.words);
    if (wordCount > 48) score *= 0.68;
    else if (wordCount > 38) score *= 0.86;
    if (wordCount < 5) score *= 0.55;

    sentence.isGreeting = GREETING_RE.test(sentence.text) || OUTRO_RE.test(sentence.text);
    sentence.isPromo = PROMO_RE.test(sentence.text);
    sentence.isFiller = sentence.isGreeting || sentence.isPromo;
    if (sentence.isPromo) score *= 0.3;
    else if (sentence.isGreeting) score *= 0.5;

    sentence.relevance = Number.isFinite(score) ? score : 0;
    sentence.valid = sentence.tokens.length >= 2 && sentence.words >= 3;
  }

  const maxRelevance = Math.max(...sentences.map((s) => s.relevance), 0);
  for (const sentence of sentences) {
    sentence.normRelevance = maxRelevance > 0 ? sentence.relevance / maxRelevance : 0;
  }

  const jaccard = (a, b) => {
    if (a.size === 0 || b.size === 0) return 0;
    let intersection = 0;
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    for (const term of small) if (large.has(term)) intersection += 1;
    return intersection / (a.size + b.size - intersection);
  };

  /**
   * Maximal Marginal Relevance selection.
   * @param {Array} pool
   * @param {number} count
   * @param {{minWords?: number, maxWords?: number, diversity?: number}} options
   */
  const selectDiverse = (pool, count, options = {}) => {
    const { minWords = 4, diversity = 0.3 } = options;
    const candidates = pool.filter((s) => s.valid && s.words >= minWords);
    if (candidates.length === 0) return [];
    const chosen = [];
    const chosenIds = new Set();

    // Prefer sentences that are not overly long.
    const lengthFactor = (s) => {
      if (s.words > 48) return 0.6;
      if (s.words > 38) return 0.82;
      return 1;
    };

    while (chosen.length < count && chosenIds.size < candidates.length) {
      let best = null;
      let bestScore = -Infinity;
      for (const candidate of candidates) {
        if (chosenIds.has(candidate.index)) continue;
        let maxSim = 0;
        for (const picked of chosen) {
          const sim = jaccard(candidate.termSet, picked.termSet);
          if (sim > maxSim) maxSim = sim;
        }
        const score =
          0.78 * candidate.normRelevance * lengthFactor(candidate) - diversity * maxSim;
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (!best) break;
      if (chosen.length > 0 && best.normRelevance === 0) break;
      chosen.push(best);
      chosenIds.add(best.index);
    }
    return chosen;
  };

  // --- TL;DR ------------------------------------------------------------
  const validSentences = sentences.filter((s) => s.valid);
  const sentenceBudget = validSentences.length;
  let tldrCount = Math.min(limits.tldr, Math.max(1, Math.floor(sentenceBudget * 0.2) || 1));
  if (sentenceBudget < 6) tldrCount = 1;

  const nonFillerSentences = validSentences.filter((s) => !s.isFiller);
  let tldrPool = nonFillerSentences.length ? nonFillerSentences : validSentences;
  const concisePool = tldrPool.filter((s) => s.words <= 34);
  if (concisePool.length >= tldrCount * 3) tldrPool = concisePool;
  const tldrSentences = selectDiverse(tldrPool, tldrCount, {
    minWords: 5,
    diversity: 0.26,
  }).sort((a, b) => a.index - b.index);

  const tldr = tldrSentences.map((s) => polishSentence(shortenWords(s.text, 46))).join(' ');

  // --- Key points -------------------------------------------------------
  const tldrIds = new Set(tldrSentences.map((s) => s.index));
  let pointCount = Math.min(limits.points, Math.max(1, Math.floor(sentenceBudget * 0.42)));
  if (validSentences.length < 5) pointCount = Math.min(pointCount, 2);

  let pointPool = validSentences.filter((s) => !tldrIds.has(s.index));
  if (pointPool.filter((s) => s.valid).length < pointCount) {
    // Very short transcript: allow TL;DR sentences to double as key points.
    pointPool = validSentences;
  }
  const nonFillerPool = pointPool.filter((s) => !s.isFiller);
  const keyPointSentences = selectDiverse(
    nonFillerPool.length >= pointCount ? nonFillerPool : pointPool,
    pointCount,
    { minWords: 4, diversity: 0.3 },
  ).sort((a, b) => a.index - b.index);

  const keyPoints = keyPointSentences.map((s) => polishSentence(shortenWords(s.text, 42)));

  // --- Outline / chapters ----------------------------------------------
  const chapters = [];
  const validForChapters = sentences.filter((s) => s.valid || s.words >= 4);
  if (validForChapters.length >= 3 && totalWords >= 60) {
    let chapterCount;
    if (effectiveDuration > 0) chapterCount = Math.round(effectiveDuration / 150);
    else chapterCount = Math.round(totalWords / 170);
    chapterCount = clamp(chapterCount, 2, limits.chapters);
    chapterCount = Math.min(chapterCount, Math.max(1, Math.floor(validForChapters.length / 2)));

    if (chapterCount >= 1) {
      const total = validForChapters.reduce((sum, s) => sum + Math.max(1, s.words), 0);
      const boundaries = [0];
      let cumulative = 0;
      let targetIndex = 1;
      for (let i = 0; i < validForChapters.length && targetIndex < chapterCount; i += 1) {
        cumulative += Math.max(1, validForChapters[i].words);
        const target = (total * targetIndex) / chapterCount;
        if (cumulative >= target) {
          const boundary = i + 1;
          if (
            boundary > boundaries[boundaries.length - 1] &&
            validForChapters.length - boundary >= chapterCount - targetIndex
          ) {
            boundaries.push(boundary);
            targetIndex += 1;
          }
        }
      }
      while (boundaries.length < chapterCount) {
        const last = boundaries[boundaries.length - 1];
        boundaries.push(Math.min(validForChapters.length - 1, last + 1));
      }
      boundaries.push(validForChapters.length);

      const usedLabelStems = [];
      const isUsedStem = (value) =>
        usedLabelStems.some(
          (used) =>
            used === value ||
            (used.length >= 4 && value.length >= 4 && (used.startsWith(value.slice(0, 4)) || value.startsWith(used.slice(0, 4)))),
        );

      for (let c = 0; c < chapterCount; c += 1) {
        const startIndex = boundaries[c];
        const endIndex = boundaries[c + 1];
        if (endIndex <= startIndex) continue;
        const chunk = validForChapters.slice(startIndex, endIndex);

        // Top representative sentence in this chunk.
        const representative =
          [...chunk]
            .filter((s) => !s.isPromo && s.words >= 5)
            .sort((a, b) => {
              const lengthBonus = (s) => (s.words <= 38 ? 1 : 0.7);
              return b.relevance * lengthBonus(b) - a.relevance * lengthBonus(a);
            })[0] ??
          chunk[0];

        // Label = top 2-3 distinctive terms in this section.
        const localCounts = new Map();
        for (const sentence of chunk) {
          for (const term of sentence.termSet) {
            localCounts.set(term, (localCounts.get(term) ?? 0) + 1);
          }
        }
        const ranked = [...localCounts.entries()]
          .map(([term, count]) => ({
            term,
            score: (1 + Math.log(count)) * idf(term),
            count,
          }))
          .sort((a, b) => b.score - a.score);

        // Prefer a phrase that actually occurs in this section (e.g. "weighted sum"),
        // then fall back to one or two strong single terms.
        const localBigrams = new Map();
        for (const sentence of chunk) {
          const tokens = sentence.tokens ?? [];
          for (let i = 0; i < tokens.length - 1; i += 1) {
            const a = tokens[i];
            const b = tokens[i + 1];
            if (a.stem === b.stem || a.stem.length < 3 || b.stem.length < 3) continue;
            const key = `${a.stem} ${b.stem}`;
            const existing = localBigrams.get(key);
            if (existing) existing.count += 1;
            else localBigrams.set(key, { count: 1, a, b });
          }
        }
        const topBigram = [...localBigrams.values()]
          .filter((entry) => entry.count >= 2 && !isUsedStem(entry.a.stem) && !isUsedStem(entry.b.stem))
          .map((entry) => ({
            ...entry,
            score: entry.count * ((idf(entry.a.stem) + idf(entry.b.stem)) / 2),
          }))
          .sort((a, b) => b.score - a.score)[0];

        let label;
        if (topBigram) {
          const first = uniqDisplay(displayByStem, topBigram.a.stem, topBigram.a.display);
          const second = uniqDisplay(displayByStem, topBigram.b.stem, topBigram.b.display);
          label = titleCase(`${first} ${second}`);
          usedLabelStems.push(topBigram.a.stem, topBigram.b.stem);
        } else {
          const labelTerms = [];
          for (const entry of ranked) {
            if (labelTerms.length >= 2) break;
            if (entry.term.length < 3 || isUsedStem(entry.term)) continue;
            if (labelTerms.length && entry.count < 2 && ranked[0].count >= 2) break;
            if (labelTerms.some((term) => term.slice(0, 4) === entry.term.slice(0, 4))) continue;
            labelTerms.push(entry.term);
          }
          if (!labelTerms.length) {
            for (const entry of ranked) {
              if (labelTerms.length >= 2) break;
              if (entry.term.length >= 3 && !labelTerms.includes(entry.term)) labelTerms.push(entry.term);
            }
          }
          for (const term of labelTerms) usedLabelStems.push(term);
          label = labelTerms.length
            ? labelTerms
                .map((term) => titleCase(uniqDisplay(displayByStem, term, term)))
                .join(' · ')
            : `Part ${c + 1}`;
        }

        chapters.push({
          start: Math.max(0, chunk[0].start),
          title: label,
          summary: polishSentence(shortenWords(representative.text, 34)),
        });
      }
    }
  }

  // --- Keywords ---------------------------------------------------------
  const minCount = totalWords < 140 ? 1 : 2;
  const unigramRanked = [...tfGlobal.entries()]
    .filter(([term, count]) => count >= minCount && term.length >= 3)
    .map(([term, count]) => ({
      term,
      display: uniqDisplay(displayByStem, term, term),
      score: (1 + Math.log(count)) * idf(term),
      count,
    }))
    .sort((a, b) => b.score - a.score);

  // Frequent two-word phrases made of adjacent content words.
  const bigramCounts = new Map();
  const bigramDisplay = new Map();
  for (const sentence of sentences) {
    for (let i = 0; i < sentence.tokens.length - 1; i += 1) {
      const a = sentence.tokens[i];
      const b = sentence.tokens[i + 1];
      if (a.stem === b.stem) continue;
      if (a.stem.length < 3 || b.stem.length < 3) continue;
      const key = `${a.stem} ${b.stem}`;
      bigramCounts.set(key, (bigramCounts.get(key) ?? 0) + 1);
      if (!bigramDisplay.has(key)) bigramDisplay.set(key, `${a.display} ${b.display}`);
    }
  }
  const bigramMin = totalWords < 250 ? 2 : 2;
  const topBigrams = [...bigramCounts.entries()]
    .filter(([, count]) => count >= bigramMin)
    .map(([key, count]) => {
      const [a, b] = key.split(' ');
      return {
        key,
        display: bigramDisplay.get(key) ?? key,
        score: count * ((idf(a) + idf(b)) / 2),
        count,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(3, Math.floor(limits.keywords / 3)));

  const keywords = [];
  const usedStems = new Set();
  for (const bigram of topBigrams) {
    if (keywords.length >= limits.keywords) break;
    keywords.push(bigram.display);
    for (const part of bigram.key.split(' ')) usedStems.add(part);
  }
  for (const entry of unigramRanked) {
    if (keywords.length >= limits.keywords) break;
    if (usedStems.has(entry.term)) continue;
    keywords.push(entry.display);
    usedStems.add(entry.term);
  }
  // If bigram filtering removed too many, top up with remaining unigrams.
  for (const entry of unigramRanked) {
    if (keywords.length >= limits.keywords) break;
    if (!keywords.includes(entry.display)) keywords.push(entry.display);
  }

  const wordCount = totalWords;
  const speakingWpm =
    effectiveDuration > 10 ? Math.round(wordCount / (effectiveDuration / 60)) : null;

  return {
    engine: 'local',
    tldr,
    keyPoints,
    chapters,
    keywords,
    actionItems: [],
    audience: '',
    stats: {
      wordCount,
      sentenceCount: validSentences.length,
      readingMinutes: Math.max(1, Math.round(wordCount / 220)),
      speakingWpm,
      durationSeconds: Math.round(effectiveDuration),
    },
  };
}

/**
 * Plain text version of a summary, for clipboard / Markdown export.
 */
export function summaryToText(summary) {
  if (!summary) return '';
  const lines = [];
  if (summary.tldr) {
    lines.push('TL;DR', summary.tldr, '');
  }
  if (summary.keyPoints?.length) {
    lines.push('Key points');
    for (const point of summary.keyPoints) lines.push(`- ${point}`);
    lines.push('');
  }
  if (summary.actionItems?.length) {
    lines.push('Action items');
    for (const item of summary.actionItems) lines.push(`- ${item}`);
    lines.push('');
  }
  if (summary.audience) {
    lines.push(`Who it is for: ${summary.audience}`, '');
  }
  if (summary.chapters?.length) {
    lines.push('Outline');
    for (const chapter of summary.chapters) {
      lines.push(`- ${formatClock(chapter.start)} — ${chapter.title}: ${chapter.summary}`);
    }
    lines.push('');
  }
  if (summary.keywords?.length) {
    lines.push(`Keywords: ${summary.keywords.join(', ')}`);
  }
  return lines.join('\n').trim();
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const __test = { stem, contentTokens, STOPWORDS };
