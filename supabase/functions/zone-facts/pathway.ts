// "Letting Go: a year of practice" - an original recovery-inspired pathway for the Mindful Moment.
// 52 weekly themes in four seasons, each walked through the same 7-day rhythm. Every reading is written fresh
// each morning from the week's theme and the day's step; nothing here quotes or imitates any book or program.
import { PRACTICES, minutesForWeek, START } from "./library.ts";
export type Week = { title: string; focus: string; word: string; symbol: string; practice: string };
export const SEASONS = ["Waking up", "Letting go", "Boundaries and care", "Living it"];
export const WEEKS: Week[] = [
  // Season 1 · Waking up
  { title: "Arriving", focus: "Begin where you are, exactly as you are; nothing needs fixing before you start.", word: "begin", symbol: "seed", practice: "breath counting" },
  { title: "Noticing", focus: "Awareness comes before change: this week is for seeing your patterns clearly, without judging them.", word: "notice", symbol: "lamp", practice: "noting" },
  { title: "One Day at a Time", focus: "Today is the only day you can actually live, and it is enough to carry.", word: "today", symbol: "sun", practice: "breath counting" },
  { title: "What's Mine to Hold", focus: "Some things are yours to tend and some never were; learning the difference lightens everything.", word: "discern", symbol: "cup", practice: "noting" },
  { title: "Feelings as Messengers", focus: "Feelings aren't problems to solve; they carry information worth hearing.", word: "feel", symbol: "wave", practice: "body scan" },
  { title: "Honest With Yourself", focus: "Gentle honesty about what's true is the ground every other change stands on.", word: "truth", symbol: "still water", practice: "open awareness" },
  { title: "Quieting the Inner Critic", focus: "The voice that tears you down isn't the truth about you, and it can be answered kindly.", word: "kindness", symbol: "feather", practice: "loving-kindness" },
  { title: "Seeing the Pattern", focus: "Old habits repeat until you can see them clearly enough to choose differently.", word: "pattern", symbol: "labyrinth", practice: "noting" },
  { title: "Permission to Rest", focus: "Rest isn't a reward you earn; it's part of how you heal.", word: "rest", symbol: "moon", practice: "body scan" },
  { title: "Asking for Help", focus: "Letting yourself be supported is a strength, not a failure.", word: "reach", symbol: "tree", practice: "loving-kindness" },
  { title: "Beginner's Mind", focus: "Meet each day fresh, without assuming you already know how it will go.", word: "open", symbol: "ensō", practice: "open awareness" },
  { title: "Coming Home to the Body", focus: "Your body keeps the record of what you feel; listening to it is a way back to yourself.", word: "home", symbol: "mountain", practice: "body scan" },
  { title: "Honoring the Beginning", focus: "Look at how far you've come since the first week, and honor the courage it took to start.", word: "thanks", symbol: "bodhi leaf", practice: "gratitude" },
  // Season 2 · Letting go
  { title: "Acceptance", focus: "Acceptance isn't approval; it's ending the fight with what already is.", word: "accept", symbol: "river", practice: "open awareness" },
  { title: "Surrender", focus: "Surrender is setting down the effort to control what was never yours to control.", word: "release", symbol: "empty bowl", practice: "so hum" },
  { title: "Releasing Outcomes", focus: "Do your part fully, then let the result unfold without your grip on it.", word: "offer", symbol: "seed", practice: "breath counting" },
  { title: "Other People's Choices", focus: "Other people are allowed to make their own choices, even ones you would never make.", word: "allow", symbol: "cloud", practice: "loving-kindness" },
  { title: "Detaching With Love", focus: "You can care deeply about someone without carrying what belongs to them.", word: "love", symbol: "dove", practice: "loving-kindness" },
  { title: "Grief and Endings", focus: "Endings deserve to be felt; grief is love that has lost its usual place to go.", word: "grieve", symbol: "leaf", practice: "body scan" },
  { title: "Forgiving Yourself", focus: "You did the best you could with what you knew; you can learn without punishing yourself.", word: "forgive", symbol: "hazelnut", practice: "loving-kindness" },
  { title: "Forgiving Others", focus: "Forgiveness frees you; it doesn't excuse harm or require you to reconnect.", word: "free", symbol: "feather", practice: "loving-kindness" },
  { title: "Loosening Resentment", focus: "Resentment keeps an old hurt alive; loosening it is something you do for yourself.", word: "loosen", symbol: "ember", practice: "noting" },
  { title: "Facing Fear", focus: "Fear is a signal, not a command; you can feel it and still move toward what matters.", word: "courage", symbol: "mountain", practice: "breath counting" },
  { title: "Living With Uncertainty", focus: "Not knowing is part of being alive, and you can find steadiness inside it.", word: "steady", symbol: "still water", practice: "open awareness" },
  { title: "Enough Without Perfect", focus: "Perfectionism is fear in a nice outfit; good enough lets you actually live.", word: "enough", symbol: "ensō", practice: "gratitude" },
  { title: "Trusting the Process", focus: "Halfway around the year: growth is happening even when you can't see it yet.", word: "trust", symbol: "tree", practice: "so hum" },
  // Season 3 · Boundaries and care
  { title: "Boundaries", focus: "A boundary is a clear line that protects what matters to you, held with kindness.", word: "boundary", symbol: "mountain", practice: "breath counting" },
  { title: "The Freedom of No", focus: "Every honest no makes room for a true yes.", word: "no", symbol: "lamp", practice: "noting" },
  { title: "Knowing What You Need", focus: "Your needs are real and worth naming, first to yourself and then to others.", word: "need", symbol: "cup", practice: "body scan" },
  { title: "Self-Compassion", focus: "Treat yourself the way you'd treat a dear friend who is struggling.", word: "gentle", symbol: "lotus", practice: "loving-kindness" },
  { title: "Caring Without Caretaking", focus: "Caring supports another person; caretaking takes over their life and quietly drains yours.", word: "care", symbol: "river", practice: "noting" },
  { title: "Beyond People-Pleasing", focus: "Your worth doesn't depend on keeping everyone happy.", word: "worth", symbol: "sun", practice: "mantra" },
  { title: "Anger as Information", focus: "Anger often points to a line that was crossed; it deserves to be heard, not obeyed or buried.", word: "listen", symbol: "ember", practice: "body scan" },
  { title: "Speaking Up", focus: "Saying what's true for you, clearly and kindly, is an act of self-respect.", word: "voice", symbol: "wave", practice: "mantra" },
  { title: "Guarding Your Energy", focus: "Your time and energy are limited and precious; spend them on what truly matters to you.", word: "energy", symbol: "candle", practice: "candle gazing" },
  { title: "Joy Without Guilt", focus: "You're allowed to enjoy your life fully, without earning it first.", word: "joy", symbol: "sun", practice: "gratitude" },
  { title: "Being Enough", focus: "You are already enough, before you accomplish anything today.", word: "enough", symbol: "still water", practice: "mantra" },
  { title: "Making Amends", focus: "Owning your part and making things right where you can, without drowning in shame.", word: "repair", symbol: "hazelnut", practice: "noting" },
  { title: "Trusting Yourself", focus: "You can learn to trust your own sense of what's right for you.", word: "trust", symbol: "lamp", practice: "open awareness" },
  // Season 4 · Living it
  { title: "Presence", focus: "Life happens only in this moment; this week is for showing up to it.", word: "here", symbol: "candle", practice: "candle gazing" },
  { title: "Relationships as Mirrors", focus: "The people closest to you show you where you're still growing.", word: "mirror", symbol: "still water", practice: "loving-kindness" },
  { title: "Love That Doesn't Control", focus: "Real love leaves the other person free.", word: "free", symbol: "dove", practice: "loving-kindness" },
  { title: "Belonging", focus: "You don't have to do this alone; connection is part of healing.", word: "belong", symbol: "tree", practice: "loving-kindness" },
  { title: "Giving Freely", focus: "Giving without needing anything back connects you to something larger than yourself.", word: "give", symbol: "cup", practice: "walking" },
  { title: "Play", focus: "Lightness and fun aren't distractions from growth; they're part of it.", word: "play", symbol: "feather", practice: "walking" },
  { title: "Purpose", focus: "Notice what gives your days meaning, and let it guide where you put your heart.", word: "purpose", symbol: "wheel", practice: "mantra" },
  { title: "Patience", focus: "Growth keeps its own pace; patience is trusting it.", word: "patience", symbol: "seed", practice: "breath counting" },
  { title: "Welcoming Change", focus: "Change is constant; you can meet it with curiosity instead of dread.", word: "change", symbol: "river", practice: "walking" },
  { title: "Hope", focus: "Hope is choosing to believe things can be different, and living a little like they already are.", word: "hope", symbol: "sun", practice: "gratitude" },
  { title: "Gratitude", focus: "Noticing what's good doesn't deny what's hard; it widens what you can see.", word: "thanks", symbol: "bodhi leaf", practice: "gratitude" },
  { title: "Wholeness", focus: "Every part of your story belongs, including the hard chapters.", word: "whole", symbol: "ensō", practice: "open awareness" },
  { title: "Coming Home", focus: "A full year walked: honor who you've become, and begin again.", word: "home", symbol: "lotus", practice: "gratitude" },
];
export const ARC = [
  { step: "Notice", prompt: "notice where this week's theme shows up in her life right now, gently and without judging it" },
  { step: "Understand", prompt: "understand what the old way protects, where it may have come from, and why it once made sense" },
  { step: "Feel", prompt: "feel it in the body and heart: the emotions and sensations that come with it" },
  { step: "Release", prompt: "the letting go itself: what loosening her grip on this could look like today" },
  { step: "Practice", prompt: "one small, concrete, doable action today that lives the theme" },
  { step: "With others", prompt: "how the theme plays out in relationships, and one way to show up a little differently there" },
  { step: "Integrate", prompt: "gratitude for the week's practice, rest, and the one thing to carry forward" },
];
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / 86400000);
// null before the start date, so the four traditions carry on until the pathway begins
export function pathwayFor(date: string, start: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const k = dayDiff(date, start); if (k < 0) return null;
  const wi = Math.floor(k / 7) % WEEKS.length, di = k % 7; const w = WEEKS[wi], a = ARC[di];
  const habitDay = Math.max(0, dayDiff(date, START)); const habitWeek = Math.floor(habitDay / 7) + 1;
  return {
    mode: "pathway", pathway: "Letting Go", season: SEASONS[Math.floor(wi / 13)], week: wi + 1, day: di + 1, cycle: Math.floor(k / 364) + 1,
    theme: w.title, focus: w.focus, step: a.step, step_prompt: a.prompt, intention_word: w.word,
    header_line: `Letting Go · Week ${wi + 1} · Day ${di + 1} · ${w.title} · ${a.step}`,
    symbol: w.symbol, practice: { name: w.practice, how: PRACTICES[w.practice] },
    day_number: habitDay + 1, minutes: minutesForWeek(habitWeek), when: "after the gym, before work",
  };
}
