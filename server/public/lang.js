/**
 * Claude Wrapper — the language of a text, by its letters and commonest words, given the language
 * the user prefers (the gear menu's): a text with words of several languages counts as the preferred
 * one. For the chat page: the voice that reads a text, and whether it still has to be translated.
 *
 * - textLang.has(lang, text): whether it has words of `lang`. Languages of one alphabet are told by
 *   the letters only they have; a text that could be in either counts as `lang`. One written in
 *   Latin letters counts only while most of the text is in them: names and commands are in Latin
 *   letters in any language, and its voice can't read the others.
 * - textLang.of(text, preferred): the preferred language when the text has words of it, else 'ru',
 *   'uk' or 'en' by its letters, null without any. Code is left out.
 * - textLang.own(text): what the text says itself: without its code, links and what it quotes.
 */
'use strict';

const textLang = (() => {
  // Cyrillic: the letters a language has besides those all of them share, and those that tell it.
  const SHARED = 'абвгдежзиклмнопрстуфхцчш';
  const CYRILLIC = {
    ru: ['йщъыьэюяё', 'ыэё'],
    uk: ['йщьюяіїєґ', 'іїєґ'],
    be: ['йыьэюяёіў', 'ў'],
    bg: ['йщъьюя', ''],
    sr: ['ђјљњћџ', 'ђјљњћџ'],
    mk: ['ѓѕјљњќџ', 'ѓѕќ'],
    kk: ['йщъыьэюяёіәғқңөұүһ', 'әғқңұһ'],
  };
  const ARABIC = { ar: /[ةىإأؤ]/, fa: /[پچژگ]/, ur: /[ٹڈڑںے]/ };
  const SCRIPTS = {
    el: /\p{Script=Greek}{2}/u, hy: /\p{Script=Armenian}{2}/u, ka: /\p{Script=Georgian}{2}/u, he: /\p{Script=Hebrew}{2}/u,
    hi: /\p{Script=Devanagari}/u, bn: /\p{Script=Bengali}/u, th: /\p{Script=Thai}/u, ko: /\p{Script=Hangul}/u,
    ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  };
  // The commonest words of the languages written in Latin letters.
  const LATIN = {
    en: 'the of and to in is it that for with as on was are this be you not have from by at or an will can',
    de: 'der die das und ist nicht ein eine einer mit für auf von zu den dem des sich auch wird sind im nach bei aus ich sie wir es',
    fr: 'le la les des une un est et dans pour que qui sur avec pas vous nous au aux ce cette sont être il elle du en plus',
    es: 'el la los las del una un es y en que por con para no como se su al lo más pero este esta son',
    it: 'il lo la le gli di che è per un una con non sono del della dei delle nel nella si da come più anche',
    pt: 'o os as um uma de do da dos das em no na que para com não é se por mais como ao sua seu são',
    nl: 'de het een van en is dat op te zijn niet met voor aan er ook als bij naar maar deze',
    pl: 'i w na nie to się jest z do że jak o co ale tak po od dla przez są',
    cs: 'a v na je se že to s z do pro ale jako by si ve o jsou nebo',
    sk: 'a v na je sa že to s z do pre ale ako by si vo o sú alebo',
    ro: 'și în de la cu un o este că pe din pentru nu sunt mai care ce',
    hu: 'a az és egy hogy nem is van ez meg de csak már mint',
    tr: 've bir bu için ile de da çok daha olarak olan gibi en ama',
    az: 've bir bu üçün ilə də ki deyil kimi olan isə',
    uz: 'va bir bu uchun bilan ham emas kerak yoki',
    sv: 'och i att det som en på är av för med den till inte har jag',
    da: 'og i at det som en på er af for med den til ikke har jeg efter hvad nogle',
    nb: 'og i at det som en på er av for med den til ikke har jeg etter hva noen',
    fi: 'ja on ei että se oli en mutta kun niin hän tämä',
    et: 'ja on ei et see kui ka oma või mis seda aga siis',
    lt: 'ir yra kad su iš į ne tai kaip bet ar už nuo gali',
    lv: 'un ir ka ar no uz nav kā bet vai lai šis tas var',
    vi: 'và của là có cho không một những được trong với các',
    id: 'dan yang di ke dari untuk dengan ini itu pada tidak dalam adalah',
    hr: 'i u je na se da za od su ali kao to',
    sl: 'in je na se da za ne ki so pa kot tudi ali bi lahko',
  };
  // English words that would pass for the ones above.
  const ALSO_ENGLISH = new Set((LATIN.en + ' a i o do no so he me we come per plus con non son van man over by al la el').split(' '));
  const COMMON = Object.fromEntries(Object.entries(LATIN).map(([lang, words]) => [lang, words.split(' ').filter((w) => lang === 'en' || !ALSO_ENGLISH.has(w))]));

  const count = (text, re) => (text.match(re) || []).length;

  function hasCyrillic(lang, text) {
    const words = text.toLowerCase().match(/\p{Script=Cyrillic}{2,}/gu);
    if (!words) return false;
    const [letters, tell] = CYRILLIC[lang];
    if (tell && words.some((w) => [...tell].some((c) => w.includes(c)))) return true;
    const known = new Set(SHARED + letters);
    return words.every((w) => [...w].every((c) => known.has(c)));
  }

  function hasLatin(lang, text) {
    if (!COMMON[lang]) return false;
    const latin = count(text, /\p{Script=Latin}/gu);
    if (latin <= count(text, /\p{L}/gu) - latin) return false;
    const words = new Set(text.toLowerCase().match(/\p{L}+/gu));
    const score = (l) => COMMON[l].filter((w) => words.has(w)).length;
    const own = score(lang), english = score('en');
    const best = Math.max(...Object.keys(COMMON).filter((l) => l !== 'en' && l !== lang).map(score));
    // Two of its words at least. English gets mixed into any language, the others don't into each other.
    return own >= 2 && (lang === 'en' ? own * 2 >= best : own >= best && own * 3 >= english);
  }

  function has(lang, text) {
    const t = String(text || '');
    if (CYRILLIC[lang]) return hasCyrillic(lang, t);
    if (ARABIC[lang]) return /\p{Script=Arabic}{2}/u.test(t) && (ARABIC[lang].test(t) || !Object.keys(ARABIC).some((l) => l !== lang && ARABIC[l].test(t)));
    if (lang === 'zh') return /\p{Script=Han}/u.test(t) && !SCRIPTS.ja.test(t);
    if (SCRIPTS[lang]) return SCRIPTS[lang].test(t);
    return hasLatin(lang, t);
  }

  const withoutCode = (text) => String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]+`/g, ' ');

  /** 'ru', 'uk' or 'en' by the letters alone, as TTS / STT Aloud tells it; null without letters. */
  function guess(text) {
    const sample = text.slice(0, 4000);
    const cyr = count(sample, /[а-яёіїєґ]/gi), lat = count(sample, /[a-z]/gi);
    if (!cyr && !lat) return null;
    if (lat > cyr * 2) return 'en';
    return /[іїєґ]/i.test(sample) ? 'uk' : 'ru';
  }

  const own = (text) => withoutCode(text)
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/«[^»]*»|“[^”]*”|„[^“”]*[“”]|"[^"\n]*"|(?<![\p{L}\d])'[^'\n]*'(?![\p{L}\d])/gu, ' ');

  return {
    has,
    own,
    of(text, preferred) {
      const words = withoutCode(text);
      return has(preferred, words) || has(preferred, own(text)) ? preferred : guess(words);
    },
  };
})();
