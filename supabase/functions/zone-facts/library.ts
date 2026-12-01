// Vetted Mindful Moment library. quote=true: public-domain translation or standard short rendering, shown in quotes.
// quote=false: faithful paraphrase, shown without quotation marks and labeled "in paraphrase".
export type Teaching = { t: string; source: string; text: string; quote: boolean; symbol: string; practice: string };
export const LIBRARY: Record<string, Teaching[]> = {
  Buddhism: [
    { t: "Buddhism", source: "Dhammapada, verse 1 (Müller translation)", text: "All that we are is the result of what we have thought: it is founded on our thoughts, it is made up of our thoughts.", quote: true, symbol: "lotus", practice: "noting" },
    { t: "Buddhism", source: "Dhammapada, verse 5 (Müller translation)", text: "Hatred does not cease by hatred at any time: hatred ceases by love, this is an old rule.", quote: true, symbol: "ember", practice: "loving-kindness" },
    { t: "Buddhism", source: "Dhammapada, verse 103 (Müller translation)", text: "If one man conquer in battle a thousand times thousand men, and if another conquer himself, he is the greatest of conquerors.", quote: true, symbol: "mountain", practice: "breath counting" },
    { t: "Buddhism", source: "The Heart Sutra", text: "Form is emptiness, emptiness is form.", quote: true, symbol: "ensō", practice: "open awareness" },
    { t: "Buddhism", source: "Anapanasati Sutta", text: "Breathing in long, know that you are breathing in long; breathing out short, know that you are breathing out short. Simply knowing the breath is the whole practice.", quote: false, symbol: "bodhi leaf", practice: "breath counting" },
    { t: "Buddhism", source: "Kalama Sutta", text: "Don't accept a teaching because of tradition, authority, or a persuasive speaker. Test it against your own experience, and keep what leads to wellbeing.", quote: false, symbol: "lamp", practice: "noting" },
    { t: "Buddhism", source: "Metta Sutta", text: "As a mother would protect her only child with her life, cultivate a boundless heart toward all beings.", quote: false, symbol: "lotus", practice: "loving-kindness" },
    { t: "Buddhism", source: "Mahaparinibbana Sutta, the Buddha's last words", text: "All conditioned things pass away. Strive on with diligence.", quote: false, symbol: "river", practice: "walking" },
    { t: "Buddhism", source: "Traditional Zen saying", text: "Before enlightenment, chop wood, carry water. After enlightenment, chop wood, carry water.", quote: true, symbol: "mountain", practice: "walking" },
    { t: "Buddhism", source: "Dhammapada, verse 183 (Müller translation)", text: "Not to commit any sin, to do good, and to purify one's mind, that is the teaching of all the Awakened.", quote: true, symbol: "bodhi leaf", practice: "body scan" },
    { t: "Buddhism", source: "Alagaddupama Sutta, the parable of the raft", text: "The teachings are a raft for crossing the river, not something to carry on your back once you've reached the other shore.", quote: false, symbol: "river", practice: "open awareness" },
    { t: "Buddhism", source: "Sallatha Sutta, the two arrows", text: "Pain is the first arrow. The story we tell ourselves about the pain is a second arrow, and we don't have to shoot it.", quote: false, symbol: "feather", practice: "body scan" },
  ],
  "Hinduism and Vedanta": [
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 2.47", text: "You have a right to your work, but never to its fruits. Don't let the result be your motive, and don't cling to doing nothing either.", quote: false, symbol: "seed", practice: "breath counting" },
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 6.5", text: "Lift yourself up by your own self; don't let yourself sink. The mind can be your closest friend or your fiercest enemy.", quote: false, symbol: "mountain", practice: "noting" },
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 6.19", text: "A steady mind is like a lamp in a windless place: the flame does not flicker.", quote: false, symbol: "candle", practice: "candle gazing" },
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 2.14", text: "Heat and cold, pleasure and pain, come and go. They are impermanent; learn to bear them with patience.", quote: false, symbol: "river", practice: "body scan" },
    { t: "Hinduism and Vedanta", source: "Chandogya Upanishad 6.8.7", text: "Tat tvam asi: you are that.", quote: true, symbol: "wave", practice: "open awareness" },
    { t: "Hinduism and Vedanta", source: "Isha Upanishad, verse 1", text: "All of this is pervaded by the divine. Enjoy it by letting go, and don't grasp at what belongs to another.", quote: false, symbol: "seed", practice: "gratitude" },
    { t: "Hinduism and Vedanta", source: "Brihadaranyaka Upanishad 1.3.28, the Pavamana mantra", text: "Lead me from the unreal to the real, from darkness to light, from death to immortality.", quote: true, symbol: "candle", practice: "mantra" },
    { t: "Hinduism and Vedanta", source: "Katha Upanishad 1.3.3-4", text: "The self is the rider and the body the chariot; the intellect is the charioteer, the mind the reins, and the senses the horses.", quote: false, symbol: "wheel", practice: "body scan" },
    { t: "Hinduism and Vedanta", source: "Mandukya Upanishad", text: "Om holds waking, dreaming, and deep sleep, and the silence after the sound points to what is beyond all three.", quote: false, symbol: "Om", practice: "mantra" },
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 2.48", text: "Act while established in yoga, letting go of attachment and staying even in success and failure. That evenness of mind is yoga.", quote: false, symbol: "lotus", practice: "breath counting" },
    { t: "Hinduism and Vedanta", source: "Mundaka Upanishad 3.1.1", text: "Two birds sit on the same tree. One eats the fruit; the other simply watches.", quote: false, symbol: "tree", practice: "noting" },
    { t: "Hinduism and Vedanta", source: "Bhagavad Gita 5.10", text: "One who acts without clinging remains untouched, like a lotus leaf that water cannot wet.", quote: false, symbol: "lotus", practice: "open awareness" },
  ],
  "Yogic philosophy": [
    { t: "Yogic philosophy", source: "Yoga Sutras 1.2", text: "Yoga is the stilling of the fluctuations of the mind.", quote: true, symbol: "still water", practice: "breath counting" },
    { t: "Yogic philosophy", source: "Yoga Sutras 1.12", text: "The mind is steadied through practice and non-attachment.", quote: false, symbol: "mountain", practice: "breath counting" },
    { t: "Yogic philosophy", source: "Yoga Sutras 1.14", text: "Practice becomes firmly rooted when it's done for a long time, without interruption, and with care.", quote: false, symbol: "seed", practice: "so hum" },
    { t: "Yogic philosophy", source: "Yoga Sutras 1.33", text: "Cultivate friendliness toward the happy, compassion toward those who suffer, gladness toward the good, and equanimity toward the unkind.", quote: false, symbol: "lotus", practice: "loving-kindness" },
    { t: "Yogic philosophy", source: "Yoga Sutras 2.46", text: "Sthira sukham asanam: the seat should be steady and easeful.", quote: true, symbol: "mountain", practice: "body scan" },
    { t: "Yogic philosophy", source: "Yoga Sutras 2.16", text: "The suffering that hasn't come yet can be avoided.", quote: false, symbol: "lamp", practice: "noting" },
    { t: "Yogic philosophy", source: "Yoga Sutras 2.33", text: "When disturbing thoughts arise, cultivate their opposite.", quote: false, symbol: "ember", practice: "loving-kindness" },
    { t: "Yogic philosophy", source: "Yoga Sutras 2.35", text: "When non-harming is firmly established, hostility falls away in one's presence.", quote: false, symbol: "dove", practice: "loving-kindness" },
    { t: "Yogic philosophy", source: "Yoga Sutras 1.27-28", text: "The sacred sound Om expresses the divine; repeat it while reflecting on its meaning.", quote: false, symbol: "Om", practice: "mantra" },
    { t: "Yogic philosophy", source: "Yoga Sutras 2.42", text: "From contentment comes the highest happiness.", quote: false, symbol: "sun", practice: "gratitude" },
    { t: "Yogic philosophy", source: "Traditional yogic practice, the so hum breath", text: "The breath repeats its own mantra: so on the inhale, hum on the exhale, I am that.", quote: false, symbol: "wave", practice: "so hum" },
    { t: "Yogic philosophy", source: "Yoga Sutras 3.1", text: "Concentration is binding the mind to a single place.", quote: false, symbol: "candle", practice: "candle gazing" },
  ],
  "Christian mysticism": [
    { t: "Christian mysticism", source: "Julian of Norwich, Revelations of Divine Love, chapter 27", text: "All shall be well, and all shall be well, and all manner of thing shall be well.", quote: true, symbol: "hazelnut", practice: "centering prayer" },
    { t: "Christian mysticism", source: "Julian of Norwich, Revelations of Divine Love, chapter 5", text: "Shown something the size of a hazelnut in the palm of her hand, she understood it was all that is made, and that it lasts because it is loved.", quote: false, symbol: "hazelnut", practice: "gratitude" },
    { t: "Christian mysticism", source: "Teresa of Ávila, her bookmark (Longfellow translation)", text: "Let nothing disturb thee, nothing affright thee; all things are passing; God never changeth.", quote: true, symbol: "candle", practice: "breath counting" },
    { t: "Christian mysticism", source: "Teresa of Ávila, The Interior Castle", text: "The soul is like a castle made of a single diamond, with many rooms, and prayer is the door that leads inside.", quote: false, symbol: "labyrinth", practice: "body scan" },
    { t: "Christian mysticism", source: "Brother Lawrence, The Practice of the Presence of God", text: "He felt as close to God in the noise and clatter of the kitchen as on his knees at the altar.", quote: false, symbol: "cup", practice: "walking" },
    { t: "Christian mysticism", source: "The Cloud of Unknowing", text: "Take one short word as your prayer, and let it be your shield against every distracting thought.", quote: false, symbol: "cloud", practice: "centering prayer" },
    { t: "Christian mysticism", source: "Meister Eckhart, on Gelassenheit (letting-be)", text: "Make room within yourself by letting go of your grip on outcomes; what is emptied can be filled.", quote: false, symbol: "empty bowl", practice: "open awareness" },
    { t: "Christian mysticism", source: "John of the Cross, The Dark Night", text: "The dark night is not an ending but a hidden guidance, where the soul walks by an inner light.", quote: false, symbol: "moon", practice: "centering prayer" },
    { t: "Christian mysticism", source: "Psalm 46:10 (King James Version)", text: "Be still, and know that I am God.", quote: true, symbol: "still water", practice: "centering prayer" },
    { t: "Christian mysticism", source: "Thomas à Kempis, The Imitation of Christ", text: "First keep yourself in peace, and then you will be able to bring peace to others.", quote: false, symbol: "dove", practice: "loving-kindness" },
    { t: "Christian mysticism", source: "Ignatius of Loyola, the Examen", text: "Look back over the day with gratitude, noticing where you felt most alive and where you felt most drained.", quote: false, symbol: "lamp", practice: "examen" },
    { t: "Christian mysticism", source: "Hildegard of Bingen, on viriditas", text: "A divine greening power moves through every living thing, keeping the world fresh and alive.", quote: false, symbol: "leaf", practice: "walking" },
  ],
};
export const ORDER = ["Buddhism", "Hinduism and Vedanta", "Yogic philosophy", "Christian mysticism"];
export const PRACTICES: Record<string, string> = {
  "breath counting": "Sit tall and count each exhale from 1 to 10, then start over. When you lose count, just begin again at 1.",
  "noting": "Rest on the breath. When something pulls you away, softly label it (thinking, hearing, feeling) and come back.",
  "loving-kindness": "Silently offer: may I be safe, may I be well, may I be at ease. Then offer it to someone you love, then someone difficult.",
  "open awareness": "Let attention go wide. Sounds, sensations, and thoughts come and go like weather; you are the sky they pass through.",
  "body scan": "Move attention slowly from the crown of your head to your toes, softening each place you arrive.",
  "mantra": "Choose a word from today's teaching and repeat it silently with each exhale. When you drift, return to the word.",
  "centering prayer": "Choose one sacred word. Rest in silence, and whenever you notice a thought, gently return to the word.",
  "walking": "Walk slowly, indoors or out. Feel each step: lifting, moving, placing. A Birdie walk counts if you stay with your feet.",
  "candle gazing": "Rest a soft gaze on a candle flame. When your eyes tire, close them and watch the afterimage fade.",
  "gratitude": "Bring three specific things to mind, one at a time, and stay with each for a few slow breaths.",
  "so hum": "Breathe naturally. Silently hear so as you inhale and hum as you exhale.",
  "examen": "Replay the last day like a gentle film. Where did you feel most alive? Most drained? End with thanks.",
};
export const START = "2026-09-30";
export function minutesForWeek(w: number) { return w <= 1 ? 3 : w <= 3 ? 5 : w <= 5 ? 7 : w <= 7 ? 10 : 12; }
export function mindfulFor(date: string) {
  const day = Math.max(0, Math.round((Date.parse(date + "T12:00:00Z") - Date.parse(START + "T12:00:00Z")) / 86400000));
  const tradition = ORDER[day % ORDER.length];
  const list = LIBRARY[tradition];
  const tch = list[Math.floor(day / ORDER.length) % list.length];
  const week = Math.floor(day / 7) + 1;
  return {
    day_number: day + 1, week, minutes: minutesForWeek(week), when: "after the gym, before work",
    teaching: { tradition: tch.t, source: tch.source, text: tch.text, is_exact_quote: tch.quote },
    symbol: tch.symbol, practice: { name: tch.practice, how: PRACTICES[tch.practice] },
  };
}
