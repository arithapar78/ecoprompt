// lib/prompt-rules-db.js
// Single source of truth for every word/phrase the optimizer deletes.
//
// Exports (globals, no modules — loaded via <script> before prompt-optimizer.js):
//   REMOVAL_PHRASES    — multi-word phrases deleted outright
//   REMOVAL_WORDS      — single words deleted outright
//   FILLER_WORDS       — union alias, kept for the legacy prompt-generator.js fallback
//   COMPRESSION_RULES  — structural regex rewrites
//   GENERATOR_GUIDANCE — pipeline knobs
//   SWAP_*, NUMBER_WORDS, WRAPPERS — wordy → short, symbols, ask-wrappers
//   ACTION_VERBS, OF_HEADS — word classes the grammar passes look at (never deleted)
//   TYPO_*             — spelling fixes
//
// Philosophy (research/caveman/caveman-activate.md):
//   "Drop: articles (a/an/the), filler (just/really/basically), pleasantries, hedging.
//    Technical terms exact. Code unchanged."
//
// HARD RULE — never add a negation or scope-limiter to these lists:
//   not, no, never, none, only, except, without, don't, won't, can't, isn't, …
//   Flipping meaning is worse than any token saved.
// Also never add: verbs that carry the instruction (write, fix, list, summarize…),
//   or domain nouns. Fluff only.
//
// Matching contract: entries are lowercase, matched case-insensitively,
// whole-word / whole-phrase only. Phrases are deleted unconditionally. A word on
// REMOVAL_WORDS stays only where deleting it would change what is said ("not good",
// "most important", "real estate"): see keepsMeaning() in prompt-optimizer.js.

// ════════════════════════════════════════════════════════════════════════════
// REMOVAL_PHRASES — multi-word, deleted outright (longest-first at apply time)
// ════════════════════════════════════════════════════════════════════════════

const REMOVAL_PHRASES = [

  // ── Greetings & sign-offs ─────────────────────────────────────────────────
  'hello there', 'hi there', 'hey there', 'hiya there', 'howdy there',
  'hello again', 'hi again', 'hey again',
  'hello assistant', 'hi assistant', 'hey assistant', 'dear assistant',
  'dear ai', 'dear chatbot', 'dear model', 'dear sir or madam',
  'dear sir', 'dear madam', 'to whom it may concern',
  'good morning', 'good afternoon', 'good evening', 'good day',
  'top of the morning',
  'hope you are well', "hope you're well", 'hope you are doing well',
  "hope you're doing well", 'hope all is well', 'hope everything is well',
  'hope this finds you well', 'hope this email finds you well',
  'i hope this email finds you well', 'i hope this message finds you well',
  'i hope you are well', "i hope you're well",
  'i hope you are doing well', "i hope you're doing well",
  'i hope all is well', 'hope you are having a good day',
  'hope you had a good weekend', 'hope your day is going well',
  'thank you so much', 'thanks so much', 'thank you very much',
  'thanks very much', 'thanks a lot', 'thanks a bunch', 'thanks a ton',
  'thanks a million', 'many thanks', 'thank you kindly',
  'thank you again', 'thanks again', 'thanks in advance',
  'thank you in advance', 'thanks ahead of time',
  'thank you for your time', 'thanks for your time',
  'thank you for your help', 'thanks for your help',
  'thank you for reading', 'thanks for reading',
  'thank you for your patience', 'thanks for your patience',
  'thank you for considering', 'thanks for considering',
  'best regards', 'kind regards', 'warm regards', 'best wishes',
  'all the best', 'yours truly', 'yours sincerely', 'yours faithfully',
  'with appreciation', 'with gratitude', 'with thanks',
  'much appreciated', 'greatly appreciated', 'really appreciated',
  'i appreciate it', 'i really appreciate it', 'i truly appreciate it',
  'i would appreciate it', 'i would really appreciate it',
  "i'd appreciate it", "i'd really appreciate it",
  'appreciate your help', 'appreciate the help', 'appreciate your time',
  'appreciate it', 'talk soon', 'speak soon', 'take care',
  'have a great day', 'have a good day', 'have a nice day',
  'have a great one', 'see you later',

  // ── Politeness & softeners ────────────────────────────────────────────────
  'please kindly', 'kindly please',
  'could you please', 'could you kindly', 'could you possibly',
  'could you perhaps', 'could you maybe', 'could you just',
  'can you please', 'can you kindly', 'can you possibly',
  'can you perhaps', 'can you maybe', 'can you just',
  'would you please', 'would you kindly', 'would you possibly',
  'would you mind', 'would you be so kind as to', 'would you be willing to',
  'if you would be so kind', 'if you would be so kind as to',
  'may i ask you to', 'might i ask you to', 'may i request',
  'sorry to bother you', 'sorry for bothering you', 'sorry to trouble you',
  'sorry for the trouble', 'sorry for the inconvenience',
  'sorry for the long message', 'sorry for the long prompt',
  'sorry in advance', 'apologies in advance', 'my apologies',
  'excuse me', 'pardon me', 'pardon the interruption',
  'if it is not too much trouble', "if it's not too much trouble",
  'if it is not too much to ask', "if it's not too much to ask",
  'if it is not a bother', "if it's not a bother",
  'at your earliest convenience', 'at your convenience',
  'whenever you have time', 'whenever you get a chance',
  'whenever you can', 'when you get a chance', 'when you have time',
  'when you have a moment', 'when you get a moment',
  'take your time',
  'whenever is convenient', 'at any time',
  "if you wouldn't mind", "if you don't mind", 'if you do not mind',
  'if that is okay', "if that's okay", 'if it is okay', "if it's okay",
  'if that is alright', "if that's alright", 'if that works',
  'if that is fine', "if that's fine",
  "if it's possible", 'if it is possible', 'if possible', 'if at all possible',
  'if you could', 'if you can', 'if you would', 'if you are able',
  "if you're able", 'if you happen to', 'if you get a chance',
  'i hate to ask', 'i hate to bother you', 'i know you are busy',
  "i know you're busy", 'i realize you are busy',
  'i understand if you cannot', "i understand if you can't",
  'feel free to', 'please feel free to', 'do not hesitate to',
  "don't hesitate to", 'you are welcome to', "you're welcome to",
  'be my guest', 'as always',

  // ── Weak openers / ask-wrappers ───────────────────────────────────────────
  'i was really hoping you could', 'i was hoping you could',
  'i am really hoping you could', 'i am hoping you could',
  "i'm really hoping you could", "i'm hoping you could",
  'i was hoping that you could', 'i was hoping you might',
  'i was hoping you would', 'i am hoping you can', "i'm hoping you can",
  'i would really appreciate it if you could',
  'i would appreciate it if you could', 'i would appreciate it if',
  'i would really appreciate it if',
  "i'd really appreciate it if you could", "i'd appreciate it if you could",
  "i'd really appreciate it if", "i'd appreciate it if",
  'i would really appreciate your help with',
  'i would appreciate your help with', 'i would appreciate any help',
  'appreciate your help with', 'appreciate the help with',
  'i would like you to', "i'd like you to", 'i would like for you to',
  'i need you to', 'i want you to', 'i would want you to',
  'i would like it if you', 'i would love it if you', "i'd love it if you",
  'i would love for you to', "i'd love for you to",
  'could you please help me', 'can you please help me',
  'would you please help me', 'could you help me out',
  'can you help me out', 'could you help me', 'can you help me',
  'would you help me', 'please help me out', 'please help me',
  'i need help with', 'i need some help with', 'i would like help with',
  'i want help with', 'i could use help with', 'i could use some help with',
  'looking for help with', 'in need of help with',
  'provide assistance with', 'assist me with', 'help me with',
  'i am asking you to', "i'm asking you to", 'what i am asking you to do is',
  'i am requesting', 'i would request', 'my request is', 'the request is',
  'i have a request', 'i have a small request', 'i have a favor to ask',
  "i'm reaching out because", 'i am reaching out because',
  "i'm reaching out to", 'i am reaching out to', 'i wanted to reach out',
  "i'm writing to", 'i am writing to', 'i am writing because',
  'i wanted to ask', 'i just wanted to ask', 'i wanted to know',
  'i just wanted to know', 'i wanted to see if', 'i just wanted to see if',
  'i wanted to check', 'i just wanted to check',
  'i need your help with', 'i would like your help with',
  'i was wondering if you could', 'i was wondering whether you could',
  'i was wondering if', 'i am wondering if', "i'm wondering if",
  'i was just wondering if', 'i am just wondering', 'i was just wondering',
  "i'm looking to", 'i am looking to', 'i am looking for',
  "i'm looking for", 'i am in search of',
  "i'm trying to figure out", 'i am trying to figure out',
  'i was trying to figure out', 'i am trying to understand',
  "i'm trying to understand", 'i am trying to work out',
  "i'm hoping to", 'i am hoping to', 'i was hoping to',
  "i'd like to know if", 'i would like to know if', 'i would like to know',
  "i'd like to know", 'i wanted to know if', 'i want to know if',
  'i want to know', 'i need to know', 'i just need to know',
  'i have a quick question about', 'i have a question about',
  'i have a quick question', 'i have a question', 'i have one question',
  'i have a couple of questions', 'i have a few questions',
  'my question is', 'the question is', 'my question for you is',
  'here is my question', "here's my question",
  'what i want to ask is', "what i'm trying to ask is",
  'what i am trying to ask is', "what i'm asking is", 'what i am asking is',
  'what i would like to ask is', 'what i need is', 'what i want is',
  "i'm curious about", 'i am curious about', 'i was curious about',
  "i'm curious", 'i am curious', 'i was curious',
  'basically what i need is', 'basically what i want is',
  'what i really need is', 'what i really want is',
  'the thing i need is', 'the thing i want is',
  'quick question', 'small question', 'dumb question', 'silly question',
  'random question', 'general question', 'simple question',
  'one more question', 'follow up question',
  'would it be possible', 'would it be possible for you to',
  'is it possible', 'is it possible for you to',
  'would it be okay', 'is it okay', 'would it be alright', 'is it alright',
  'would you be able to', 'are you able to', 'do you think you could',
  'do you think you can', 'do you mind',
  'could you tell me', 'can you tell me', 'could you show me',
  'can you show me', 'could you give me', 'can you give me',
  'i just wanted', 'i wanted', 'i would like', "i'd like",
  'i would love', "i'd love", 'i just need', 'i need',
  'i hope', "i'm hoping", 'i am hoping', 'i was hoping', 'i was really hoping',
  "i'm really hoping", 'i am really hoping',
  'so basically', 'so i guess', 'so i think', 'so i was thinking',
  'i was thinking', "i'm thinking", 'i am thinking', 'i think maybe',
  'i sort of feel like', 'i kind of feel like',
  'here is what i need', "here's what i need", 'here is the thing',
  "here's the thing", 'here is what i am after', 'the ask is',

  // ── Hedging & uncertainty ─────────────────────────────────────────────────
  'as far as i can tell', 'as best as i can tell', 'as far as i know',
  'as far as i understand', 'from what i can tell', 'from what i understand',
  'from what i gather', 'to my knowledge', 'to the best of my knowledge',
  'if i understand correctly', 'if i understand this correctly',
  'if i am not mistaken', "if i'm not mistaken",
  'unless i am mistaken', "unless i'm mistaken",
  'i could be wrong but', 'i may be wrong but', 'i might be wrong but',
  "correct me if i'm wrong but", "correct me if i'm wrong",
  'correct me if i am wrong', 'i am probably wrong but',
  'not sure if this makes sense but', "i don't know if this makes sense but",
  'i am not sure but', "i'm not sure but", 'i am not certain but',
  'i am not entirely sure', "i'm not entirely sure",
  'this might be a silly question but', 'this may be a silly question but',
  'this might be dumb but', 'this may be dumb but',
  'this might sound weird but', 'this may sound weird but',
  'this might sound strange but', 'this might be obvious but',
  'it would seem', 'it seems that', 'it seems like', 'it seems as though',
  'it looks like', 'it looks as though', 'it appears that',
  'it appears like', 'it appears as though',
  'it might be', 'it may be', 'it could be', 'it would be',
  'it may seem', 'it might seem', 'it could seem',
  'more or less', 'to some extent', 'to a certain extent',
  'to a large extent', 'to a degree', 'to some degree',
  'in some ways', 'in a sense', 'in a way', 'in some sense',
  'for the most part', 'in many cases', 'in most cases', 'in some cases',
  'in certain cases', 'in a lot of cases', 'more often than not',
  'at times', 'from time to time', 'every now and then',
  'roughly speaking', 'generally speaking', 'broadly speaking',
  'loosely speaking', 'strictly speaking', 'relatively speaking',
  'practically speaking', 'technically speaking',
  "i'd say", 'i would say', 'i would think', 'i would guess',
  'i would suggest', 'i would argue', 'i would imagine', 'i reckon',
  'i suppose', 'i presume', 'i tend to think', 'i tend to believe',
  'in my experience', 'in my humble opinion', 'in my honest opinion',
  'in my opinion', 'in my view', 'from my perspective',
  'from my point of view', 'from my standpoint', 'if you ask me',
  'the way i see it', 'as i see it',
  'i think that', 'i believe that', 'i feel that', 'i assume that',
  'i imagine that', 'i suspect that', 'i gather that', 'i sense that',
  'as you may know', 'as you probably know', 'as you might know',
  'as you know', 'as we know', 'as you are aware', "as you're aware",
  'kind of', 'sort of', 'a bit', 'a little', 'a little bit',
  'a tiny bit', 'a touch', 'a tad', 'somewhat of a', 'something of a',
  'more of a', 'a sort of', 'a kind of',
  'in theory', 'in principle', 'on some level', 'to be fair',
  'if i had to guess', 'my guess is', 'my sense is', 'my hunch is',

  // ── Throat-clearing & transitions ─────────────────────────────────────────
  'first and foremost', 'first of all', 'first off', 'second of all',
  'last but not least', 'last of all', 'to begin with', 'to start with',
  'to start off', 'to start off with', 'for starters', 'right off the bat',
  'to kick things off', 'without further ado',
  'by the way', 'incidentally speaking', 'on a side note', 'as a side note',
  'side note', 'on an unrelated note', 'on a related note', 'on that note',
  'while we are at it', "while we're at it", 'speaking of which',
  'that reminds me', 'come to think of it', 'now that i think about it',
  'the bottom line is', 'bottom line', 'the main point is',
  'the key thing is', 'the important thing is', 'the point is',
  'the thing is', 'the truth is', 'the reality is', 'what matters is',
  'at the end of the day', 'when all is said and done',
  'all things considered', 'all in all', 'on the whole',
  'in the grand scheme of things', 'in the big picture',
  'to make a long story short', 'long story short', 'to cut to the chase',
  'to get to the point', 'to sum it up', 'to sum up', 'in summary',
  'in conclusion', 'to conclude', 'to wrap up', 'to wrap things up',
  'going forward', 'moving forward', 'moving on', 'from here on',
  'from here on out', 'from now on', 'with that in mind',
  'that being said', 'with that being said', 'having said that',
  'that said', 'with that said', 'this being said',
  'on the other hand', 'on the flip side', 'by the same token',
  'in comparison', 'in contrast', 'by contrast', 'on the contrary',
  'that aside', 'aside from that', 'apart from that', 'other than that',
  'in addition to that', 'on top of that', 'over and above that',
  'as you can see', 'as you will see', 'as we will see',
  'as previously stated', 'as stated earlier', 'as mentioned earlier',
  'as mentioned above', 'as mentioned before', 'as noted above',
  'as i mentioned', 'as i said', 'as i stated', 'as i noted',
  'like i said', 'like i mentioned', 'as we discussed',
  'as discussed', 'as stated', 'as noted', 'as mentioned',
  'in other words', 'to put it another way', 'to put it differently',
  'to put it simply', 'simply put', 'put simply', 'that is to say',
  'what i mean is', 'what i mean by that is',
  'in general', 'in particular', 'in essence', 'in short', 'in brief',
  'in fact', 'in reality', 'in truth', 'as a matter of fact',
  'believe it or not', 'funnily enough', 'oddly enough',
  'needless to say', 'it goes without saying', 'suffice it to say',
  'to be honest', 'to be perfectly honest', 'to be completely honest',
  'to be frank', 'to be blunt', 'to be clear', 'to be specific',
  'to be precise', 'to be exact', 'to tell the truth', 'truth be told',
  'in all honesty', 'honestly speaking', 'frankly speaking',
  "for what it's worth", 'for what its worth', 'for the record',
  'now then', 'anyway then', 'so anyway', 'well then', 'alright then',
  'okay so', 'ok so', 'so yeah', 'so anyways',

  // ── Meta-commentary ───────────────────────────────────────────────────────
  'it is important to note that', 'it is important to note',
  'it is important to remember that', 'it is important to mention that',
  'it is worth mentioning that', 'it is worth mentioning',
  'it is worth noting that', 'it is worth noting',
  'it is worth pointing out that', 'it is also worth noting that',
  'it should be noted that', 'it should be mentioned that',
  'it should be pointed out that', 'it must be noted that',
  'it is also important to note', 'it is also important to mention',
  'one thing to note is', 'one thing to keep in mind is',
  'one thing worth noting is', 'another thing to note is',
  'something to keep in mind is', 'something worth noting is',
  'keep in mind that', 'bear in mind that', 'please keep in mind that',
  'please bear in mind that', 'please note that', 'please be aware that',
  'note that', 'do note that', 'just note that',
  'please remember that', 'remember that', 'do remember that',
  'as a reminder', 'just a reminder', 'as a quick reminder',
  'for context', 'for some context', 'for your reference',
  'for your information', 'just so you know', 'just so we are clear',
  "just so we're clear", 'to give you some context',
  'to give some background', 'for background', 'some background',
  'a bit of context', 'a little context',
  'i should mention that', 'i should note that', 'i should add that',
  'i want to mention that', 'i want to point out that',
  'i will also mention', 'let me mention that',
  'to clarify', 'just to clarify', 'to be clear about this',
  'let me be clear', 'let me explain', 'let me put it this way',

  // ── Intensifiers & qualifiers (multi-word) ────────────────────────────────
  'a whole lot', 'a whole lot of', 'a great deal', 'a great deal of',
  'a good deal of', 'a fair amount of', 'a fair bit of', 'a ton of',
  'a bunch of', 'a couple of', 'quite a few', 'quite a bit',
  'quite a lot', 'quite a bit of', 'a lot of', 'lots of', 'tons of',
  'plenty of', 'loads of', 'heaps of', 'a load of',
  'a large number of', 'a small number of', 'a number of',
  'a wide variety of', 'a wide range of', 'a broad range of',
  'a variety of', 'a range of', 'a selection of',
  'many different', 'various different', 'several different',
  'different kinds of', 'different types of', 'different sorts of',
  'all kinds of', 'all sorts of', 'all types of', 'any kind of',
  'some kind of', 'some sort of', 'some type of',
  'way too', 'far too', 'so very', 'so much', 'so many',
  'very very', 'really really', 'super duper',
  'more than anything', 'above all else', 'more than ever',
  'as much as possible', 'as best you can', 'as best as possible',
  'to the fullest extent', 'in every possible way',
  'really detailed', 'very detailed', 'super detailed', 'highly detailed',
  'extremely detailed', 'incredibly detailed', 'really thorough',
  'very thorough', 'really good', 'very good', 'really nice', 'very nice',
  'really great', 'very great', 'really well', 'very well written',
  'super helpful', 'really helpful', 'very helpful',
  'very detailed and thorough', 'detailed and comprehensive',
  'comprehensive and detailed', 'clear and concise', 'clear and detailed',
  'a really detailed explanation', 'a detailed explanation',
  'clear and easy to understand', 'simple to understand',
  'easy to understand', 'easy to follow', 'easy to read',
  'in a way that is really easy to understand',
  'in a way that is easy to understand',
  'in a way that students can understand', 'understandable for students',
  'in simple terms', 'in plain english', 'in layman terms',
  "in layman's terms", 'in simple language',

  // ── Tautologies & redundant pairs ─────────────────────────────────────────
  'completely eliminate', 'totally remove', 'entirely remove',
  'fully complete', 'completely finish', 'totally destroy',
  'exactly identical', 'exactly the same', 'same exact', 'exact same',
  'exactly precise', 'absolutely essential', 'absolutely necessary',
  'absolutely certain', 'absolutely perfect', 'absolutely free',
  'combine together', 'merge together', 'join together',
  'connect together', 'link together', 'gather together',
  'assemble together', 'blend together', 'mix together',
  'collaborate together', 'cooperate together', 'meet together',
  'return back', 'revert back', 'refer back', 'reply back',
  'respond back', 'reflect back', 'recall back', 'repeat again',
  'reiterate again', 'continue on', 'proceed forward', 'advance forward',
  'progress forward', 'plan ahead', 'advance planning',
  'advance notice', 'advance warning', 'future plans', 'past history',
  'past experience', 'previous history', 'prior experience',
  'summarize briefly', 'briefly summarize', 'brief summary',
  'general consensus', 'consensus of opinion', 'close proximity',
  'added bonus', 'free gift', 'free of charge', 'unexpected surprise',
  'end result', 'final outcome', 'final result', 'final conclusion',
  'end product', 'net result',
  'null and void', 'true and accurate', 'full and complete',
  'first and only', 'any and all', 'each and every', 'one and only',
  'null and empty', 'safe and secure', 'clear and obvious',
  'basic fundamentals', 'basic essentials', 'important essentials',
  'necessary requirements', 'essential requirements',
  'true facts', 'actual facts', 'real facts', 'honest truth',
  'personal opinion', 'my personal opinion', 'personal belief',
  'new innovation', 'new invention', 'new beginning', 'brand new',
  'small little', 'large big', 'tiny little', 'big huge',
  'still remains', 'still continues', 'still persists',
  'whether or not', 'the reason why', 'the reason is because',
  'reason why', 'over exaggerate', 'sudden impulse',
  'each individual', 'every single', 'various different types',
  'ask a question', 'answer back', 'estimated at about',
  'roughly around', 'approximately about',

  // ── Wordy prepositions / purpose constructions ────────────────────────────
  'in spite of the fact that', 'despite the fact that',
  'in light of the fact that', 'because of the fact that',
  'owing to the fact that', 'due to the fact that',
  'given the fact that', 'based on the fact that',
  'considering the fact that', 'regardless of the fact that',
  'the fact that', 'in view of the fact that',
  'concerning the matter of', 'regarding the matter of',
  'with reference to', 'in reference to', 'with regard to',
  'in regard to', 'with regards to', 'with respect to',
  'in relation to', 'pertaining to', 'in connection with',
  'as far as this is concerned', 'as far as that goes',
  'when it comes to', 'in terms of', 'on the subject of',
  'on the topic of', 'in the matter of',
  'at this point in time', 'at the present time', 'at the current time',
  'at this moment in time', 'at the moment', 'at this time',
  'at this point', 'currently right now', 'as of right now',
  'as of this moment', 'right about now',
  'in the event that', 'in the event of', 'in the case that',
  'in the case of', 'in the situation where', 'under circumstances where',
  'in circumstances where', 'in situations where', 'in cases where',
  'subsequent to', 'prior to', 'previous to', 'ahead of time',
  'over the course of', 'during the course of', 'throughout the course of',
  'for the duration of', 'in the course of',
  'in order for', 'for the purpose of', 'for purposes of',
  'for the sake of', 'with the aim of', 'with the goal of',
  'with the intention of', 'with the objective of', 'with a view to',
  'in an effort to', 'in a bid to', 'in an attempt to',
  'so as to', 'in order to', 'in the process of', 'in the midst of',
  'by means of', 'by virtue of', 'by way of', 'on the basis of',
  'on account of', 'in accordance with', 'in conjunction with',
  'together with', 'along with', 'as well as',
  'in the vicinity of', 'in close proximity to', 'in the neighborhood of',

  // ── Email / social fluff ──────────────────────────────────────────────────
  'just checking in', 'checking in', 'just following up',
  'i wanted to follow up', 'wanted to follow up', 'following up on',
  'following up', 'circling back on', 'just circling back',
  'circling back', 'touching base on', 'just touching base',
  'touching base', 'reaching out about', 'i wanted to touch base',
  "i'm reaching out", 'i am reaching out',
  'quick reminder', 'friendly reminder', 'gentle reminder',
  'just a friendly reminder', 'just a gentle reminder',
  'quick note', 'just a quick note', 'a quick note',
  'quick update', 'just a quick update', 'quick heads up',
  'heads up', 'just a heads up', 'fyi',
  'looking forward to hearing from you', 'i look forward to hearing from you',
  'looking forward to your reply', 'looking forward to your response',
  'looking forward to it', 'i look forward to it',
  'awaiting your response', 'awaiting your reply',
  'please let me know', 'let me know', 'let me know if',
  'let me know what you think', 'let me know your thoughts',
  'please advise', 'please confirm', 'kindly confirm',
  'as per my last message', 'as per our conversation',
  'as per my email', 'per my last email', 'as discussed previously',
  'hope that helps', 'hope this helps', 'hope that is clear',
  'hope this makes sense', 'hope that makes sense',
  'sorry for the delay', 'apologies for the delay',
  'thanks for understanding', 'thanks for bearing with me',
  'i will keep you posted', 'keep me posted', 'keep me in the loop',
  'happy to help', 'more than happy to', 'glad to help',

  // ── Weak endings ──────────────────────────────────────────────────────────
  'and stuff like that', 'and things like that', 'and stuff',
  'and things', 'and all that kind of stuff', 'and all that',
  'and all of that', 'or something like that', 'or something along those lines',
  'or anything like that', 'stuff like that', 'things like that',
  'that kind of thing', 'that sort of thing', 'this kind of thing',
  'you get the idea', 'you get the picture', 'you know what i mean',
  'you know what i am saying', 'if you know what i mean',
  'if that makes sense', 'does that make sense',
  'if that helps', 'whatever works',
  'and so on', 'and so forth', 'and everything', 'and whatever',
  'or something', 'or anything', 'or whatever', 'or so',
  'et cetera', 'and the like', 'and more', 'among other things',
  'to name a few', 'just to name a few', 'for example if',
  'anything else', 'anything like that', 'that is about it',
  "that's about it", 'that is all', "that's all", 'that is it', "that's it",

  // ── AI-prompt fluff ───────────────────────────────────────────────────────
  'i want you to act as', 'i would like you to act as', 'act as if you are',
  'act as though you are', 'act as a', 'act as an', 'act like a',
  'pretend you are', 'pretend to be', 'imagine you are',
  'imagine that you are', 'assume the role of', 'take on the role of',
  'you are an expert in', 'you are an expert', 'you are a world class',
  'you are the best', 'as an expert', 'as a professional',
  'world class expert', 'world-class expert', 'professional expert',
  'leading expert', 'seasoned expert', 'experienced professional',
  'highly skilled', 'highly experienced', 'top tier',
  'your task is to', 'your job is to', 'your goal is to',
  'the task is to', 'i need you to make sure',
  "explain like i'm five", 'explain like i am five',
  'explain it like a child', 'explain it simply',
  'go step by step', 'step by step', 'step-by-step',
  'one step at a time', 'walk me through', 'walk through',
  'break it down', 'break this down', 'break it down for me',
  'take a deep breath', 'think carefully', 'think step by step',
  'do your best', 'do your best to', 'try your best',
  'make it better', 'make it more professional', 'make it more clear',
  'make it more engaging', 'make it more interesting',
  'make this sound better', 'make this more professional',
  'make this more clear', 'make this clearer', 'make this concise',
  'make this shorter', 'make this stronger',
  'make it educational', 'make it fun', 'make it engaging',
  'make it interesting', 'make it very detailed', 'make it really detailed',
  'make it really thorough', 'make it thorough', 'make it very clear',
  'make it detailed', 'make it clear',
  'clean this up', 'polish this', 'refine this',
  'best possible', 'high quality', 'top quality', 'the best possible',
  'as detailed as possible', 'as thorough as possible',
  'in great detail', 'in as much detail as possible',
  'feel free to elaborate', 'be creative', 'be thorough', 'be detailed',
  'be comprehensive', 'be as specific as possible',

  // ── Action wrappers ───────────────────────────────────────────────────────
  'please ensure that', 'please make sure that', 'please make sure',
  'really make sure that', 'also make sure that',
  'i want to make sure that', 'try to make sure that',
  'make sure to', 'make sure you', 'be sure to', 'be sure you',
  "don't forget to", 'do not forget to', 'remember to',
  'make certain to', 'be certain to', 'ensure that',
  'i also need you to include', 'could you also include',
  'please also include', 'also please include',
  'it would be great if you could include', 'it would be great if you could',
  'it would be nice if you could', 'it would be helpful if you could',
  'i would appreciate if you could include',
  'i would love if you could include', 'in addition please include',
  'make sure to include', 'be sure to include',
  'do not forget to include', "don't forget to include",
  'try to', 'attempt to', 'go ahead and',
  'take a moment to', 'take the time to',

  // ── Direct-object "me" padding ────────────────────────────────────────────
  'write me a', 'create me a', 'give me a', 'show me a', 'draft me a',
  'build me a', 'make me a', 'generate me a', 'send me a',
  'write for me', 'create for me', 'make for me', 'draft for me',
  'build for me', 'generate for me', 'do this for me',
  'provide me with', 'furnish me with', 'supply me with',
  'explain to me', 'describe to me', 'tell me about', 'talk to me about',
  'give me information about', 'provide information about',
  'provide details about', 'give me details about',
  'give me a detailed explanation of', 'write a detailed explanation of',
  'give me an overview of', 'give me a summary of',
  'give me an idea of', 'give me a sense of',

  // ── School / audience fluff ───────────────────────────────────────────────
  'for a science fair audience', 'for my science fair', 'for science fair',
  'for my school project', 'for a school project', 'this is for school',
  'this is for my homework', 'for my homework', 'for my assignment',
  'for my class', 'for my presentation', 'for my report',
  'for middle school students', 'for high school students',
  'for college students', 'for middle school', 'for high school',
  'for beginners', 'for a beginner', 'for someone new',
  'suitable for students', 'appropriate for students', 'good for students',
  'student friendly', 'beginner friendly', 'kid friendly',
  'age appropriate', 'educational and engaging',

  // ── Discourse padding pairs ───────────────────────────────────────────────
  'you see', 'i mean', 'you know', 'like i say',
  'if you will', 'so to speak', 'as it were', 'per se',
  'at the very least', 'at the very most', 'if nothing else',
  'in any case', 'in any event', 'either way', 'one way or another',
  'as usual', 'of course', 'needless to mention',
];

// ════════════════════════════════════════════════════════════════════════════
// REMOVAL_WORDS — single words, deleted outright
// ════════════════════════════════════════════════════════════════════════════

const REMOVAL_WORDS = [

  // ── Greetings & sign-offs ─────────────────────────────────────────────────
  'hello', 'hi', 'hey', 'howdy', 'greetings', 'yo', 'hiya',
  'thanks', 'thankyou', 'thx', 'ty',
  'sincerely', 'regards', 'cheers', 'goodbye', 'bye', 'farewell',
  'welcome', 'salutations',

  // ── Politeness ────────────────────────────────────────────────────────────
  'please', 'pls', 'plz', 'kindly', 'sorry', 'apologies', 'apologize',
  'pardon', 'excuse',

  // ── Intensifiers & qualifiers ─────────────────────────────────────────────
  'just', 'really', 'very', 'super', 'quite', 'fairly', 'rather',
  'somewhat', 'slightly', 'pretty', 'real', 'too',
  'simply', 'basically', 'essentially', 'fundamentally', 'primarily',
  'actually', 'literally', 'honestly', 'frankly', 'truly', 'genuinely',
  'seriously', 'legitimately', 'realistically',
  'obviously', 'clearly', 'evidently', 'plainly', 'undoubtedly',
  'certainly', 'definitely', 'surely', 'indeed',
  'absolutely', 'totally', 'completely', 'utterly', 'entirely', 'fully',
  'wholly', 'thoroughly', 'perfectly', 'purely',
  'ultimately', 'finally', 'lastly',
  'extremely', 'incredibly', 'unbelievably', 'amazingly', 'astonishingly',
  'massively', 'hugely', 'immensely', 'deeply', 'highly', 'greatly',
  'especially', 'particularly', 'notably', 'remarkably',
  'significantly', 'substantially', 'considerably', 'dramatically',
  'enormously', 'exceptionally', 'extraordinarily', 'intensely',
  'terribly', 'awfully', 'insanely', 'ridiculously', 'wildly', 'crazily',
  'crazy', 'ultra', 'mega', 'majorly', 'somehow',
  'nice', 'good', 'great', 'awesome', 'amazing', 'fantastic',
  'wonderful', 'excellent', 'brilliant', 'lovely', 'beautiful',
  'perfect', 'ideal', 'superb', 'outstanding', 'stellar', 'terrific',
  'detailed', 'comprehensive', 'thorough', 'extensive', 'elaborate',
  'in-depth', 'robust', 'holistic', 'seamless', 'cutting-edge',
  'educational', 'engaging', 'compelling', 'captivating', 'delightful',
  'meaningful', 'impactful', 'insightful', 'valuable', 'useful',
  'helpful', 'effective', 'efficient', 'powerful', 'innovative',
  'professional', 'polished', 'refined', 'creative', 'unique',
  'special', 'important', 'crucial', 'vital', 'critical', 'key',
  'main', 'primary', 'major', 'significant',

  // ── Hedging ───────────────────────────────────────────────────────────────
  'maybe', 'perhaps', 'probably', 'possibly', 'potentially',
  'presumably', 'supposedly', 'allegedly', 'reportedly', 'apparently',
  'seemingly', 'arguably', 'conceivably', 'ostensibly',
  'roughly', 'approximately', 'nearly', 'almost', 
  'relatively', 'comparatively', 'moderately', 'reasonably',
  'typically', 'generally', 'commonly', 'usually', 'normally',
  'often', 'sometimes', 'occasionally', 'frequently', 'regularly',
  'ordinarily', 'customarily', 'largely', 'mostly', 'mainly', 'chiefly',
  'hopefully', 'ideally', 'preferably', 'admittedly',

  // ── Discourse markers & connectors ────────────────────────────────────────
  'well', 'so', 'okay', 'ok', 'right', 'alright', 'sure',
  'yeah', 'yep', 'yes', 'nope', 'hmm', 'oh', 'ah', 'ahh', 'uh', 'um',
  'huh', 'wow', 'whoa', 'hm',
  'anyway', 'anyways', 'anyhow', 'regardless', 'nonetheless', 'nevertheless',
  'however', 'moreover', 'furthermore', 'additionally', 'also',
  'besides', 'incidentally', 'meanwhile', 'similarly', 'likewise',
  'therefore', 'thus', 'hence', 'accordingly', 'consequently',
  'overall', 'altogether', 'again', 'further',
  
  'firstly', 'secondly', 'thirdly',

  // ── Time padding ──────────────────────────────────────────────────────────
  'now', 'currently', 'presently', 'today', 'nowadays',
  'already', 'still', 'yet', 'soon', 'shortly', 'eventually',
  'previously', 'formerly', 'earlier', 'beforehand',
  'afterwards', 'afterward', 'later', 'thereafter',
  'recently', 'lately', 'immediately', 'instantly', 'promptly',
  'quickly', 'rapidly', 'swiftly', 'suddenly',

  // ── Articles ──────────────────────────────────────────────────────────────
  'the', 'a', 'an',

  // ── Padding pronouns & possessives ────────────────────────────────────────
  'i', 'me', 'my', 'mine', 'myself',
  'we', 'us', 'our', 'ours', 'ourselves',
  'your', 'yours', 'yourself', 'yourselves',
  'they', 'them', 'their', 'theirs', 'themselves',
  'it', 'its', 'itself',

  // ── Misc verbal padding ───────────────────────────────────────────────────
  'etc', 'etcetera', 'whatever', 'whatnot', 'stuff', 'things',
  'thing', 'kinda', 'sorta', 'gonna', 'wanna',
  'technically',
  'said', 'mentioned', 'noted',
  'ELI5',
];

// ════════════════════════════════════════════════════════════════════════════
// FILLER_WORDS — union alias for the legacy fallback in prompt-generator.js.
// Single source: derived, never hand-maintained.
// ════════════════════════════════════════════════════════════════════════════

const FILLER_WORDS = [...REMOVAL_PHRASES, ...REMOVAL_WORDS]
  .map(w => String(w).toLowerCase().trim())
  .filter((w, i, arr) => w.length > 0 && arr.indexOf(w) === i);

// ── Structural compression rules ──────────────────────────────────────────────
// Applied BEFORE filler removal, in order.
// Each rule: { pattern: RegExp, replacement: string|Function, note: string }
//
// Rules are conservative: compress structure only when meaning survives intact.
// Shorter synonyms live in SWAP_* below, not here.

const COMPRESSION_RULES = [

  // ── Comparative constructions ─────────────────────────────────────────────────
  { pattern: /\bthe more ([^,\.]+?),\s*the more ([^,\.]+)/gi,  replacement: 'More $1 means more $2',  note: '"the-more…the-more" compression' },
  { pattern: /\bthe more ([^,\.]+?),\s*the less ([^,\.]+)/gi,  replacement: 'More $1 means less $2',  note: '"the-more…the-less"' },
  { pattern: /\bthe less ([^,\.]+?),\s*the more ([^,\.]+)/gi,  replacement: 'Less $1 means more $2',  note: '"the-less…the-more"' },

  // ── Relative clause simplification ───────────────────────────────────────────
  { pattern: /\bthat you\b/gi,                                  replacement: 'you',                    note: 'drop "that" before "you"' },
  { pattern: /([a-z],?) (?:which|that) is (\w+)(?=[,\.\s]|$)/gi, replacement: '$1 $2',                     note: '"which/that is ADJ" → ADJ' },

  // ── Ability / modal verbosity ──────────────────────────────────────────────────
  { pattern: /\byou will be able to\b/gi,   replacement: 'you can',   note: '"you will be able to" → "you can"' },
  { pattern: /\byou are able to\b/gi,       replacement: 'you can',   note: '"you are able to" → "you can"' },
  { pattern: /\bwill be able to\b/gi,       replacement: 'can',       note: '"will be able to" → "can"' },
  { pattern: /\bwas able to\b/gi,           replacement: 'could',     note: '"was able to" → "could"' },
  { pattern: /\bare able to\b/gi,           replacement: 'can',       note: '"are able to" → "can"' },
  { pattern: /\bis able to\b/gi,            replacement: 'can',       note: '"is able to" → "can"' },

  // ── "There is/are" expletive ──────────────────────────────────────────────────
  { pattern: /\bThere (?:is|are) (a|an|the) (\w+) that\b/gi,   replacement: '$1 $2 that',   note: '"There is/are [art] [noun] that" → collapse' },
  { pattern: /\bThere (?:is|are) no\b/gi,                       replacement: 'No',           note: '"There is/are no" → "No"' },

  // ── Wordy prepositions & conjunctions ────────────────────────────────────────
  { pattern: /\bin the event that\b/gi,         replacement: 'if',       note: '"in the event that" → "if"' },
  { pattern: /\bin the event of\b/gi,           replacement: 'if',       note: '"in the event of" → "if"' },
  { pattern: /\bprior to\b/gi,                  replacement: 'before',   note: '"prior to" → "before"' },
  { pattern: /\bsubsequent to\b/gi,             replacement: 'after',    note: '"subsequent to" → "after"' },
  { pattern: /\bin spite of the fact that\b/gi, replacement: 'although', note: '"in spite of the fact that" → "although"' },
  { pattern: /\bdespite the fact that\b/gi,     replacement: 'although', note: '"despite the fact that" → "although"' },
  { pattern: /\bat this point in time\b/gi,     replacement: 'now',      note: '"at this point in time" → "now"' },
  { pattern: /\bat the present time\b/gi,       replacement: 'now',      note: '"at the present time" → "now"' },
  { pattern: /\bon a (\w+) basis\b/gi,          replacement: '$1',       note: '"on a X basis" → "X"' },

  // ── Wordy verb constructions ──────────────────────────────────────────────────
  { pattern: /\bmake use of\b/gi,               replacement: 'use',          note: '"make use of" → "use"' },
  { pattern: /\bmake a decision\b/gi,           replacement: 'decide',       note: '"make a decision" → "decide"' },
  { pattern: /\bcome to a conclusion\b/gi,      replacement: 'conclude',     note: '"come to a conclusion" → "conclude"' },
  { pattern: /\btake into consideration\b/gi,   replacement: 'consider',     note: '"take into consideration" → "consider"' },
  { pattern: /\bgive consideration to\b/gi,     replacement: 'consider',     note: '"give consideration to" → "consider"' },
  { pattern: /\bprovide an explanation for\b/gi,replacement: 'explain',      note: '"provide an explanation for" → "explain"' },
  { pattern: /\bconduct an investigation\b/gi,  replacement: 'investigate',  note: '"conduct an investigation" → "investigate"' },
  { pattern: /\bperform an analysis\b/gi,       replacement: 'analyze',      note: '"perform an analysis" → "analyze"' },

  // ── Tautological pairs ────────────────────────────────────────────────────────
  { pattern: /\beach and every\b/gi,   replacement: 'every',    note: '"each and every" → "every"' },
  { pattern: /\bany and all\b/gi,      replacement: 'all',      note: '"any and all" → "all"' },
  { pattern: /\bfull and complete\b/gi,replacement: 'complete', note: '"full and complete" → "complete"' },
  { pattern: /\btrue and accurate\b/gi,replacement: 'accurate', note: '"true and accurate" → "accurate"' },
  { pattern: /\bnull and void\b/gi,    replacement: 'void',     note: '"null and void" → "void"' },

  // ── Vague quantity phrases ─────────────────────────────────────────────────────
  { pattern: /\ba large number of\b/gi,replacement: 'many',    note: '"a large number of" → "many"' },
  { pattern: /\ba number of\b/gi,      replacement: 'several', note: '"a number of" → "several"' },
  { pattern: /\ba small number of\b/gi,replacement: 'a few',   note: '"a small number of" → "a few"' },
  { pattern: /\ba wide variety of\b/gi,replacement: 'various', note: '"a wide variety of" → "various"' },
  { pattern: /\ba wide range of\b/gi,  replacement: 'various', note: '"a wide range of" → "various"' },

  // ── Hollow intensifiers with structure ────────────────────────────────────────
  { pattern: /\bthe fact that\b/gi,        replacement: 'that',    note: '"the fact that" → "that"' },
  { pattern: /\bIt is (\w+) that\b/gi,     replacement: '$1:',     note: '"It is X that" → "X:"' },
  { pattern: /\bthe reason why\b/gi,       replacement: 'why',     note: '"the reason why" → "why"' },
  { pattern: /\bthe reason that\b/gi,      replacement: 'why',     note: '"the reason that" → "why"' },
  { pattern: /\bwhether or not\b/gi,       replacement: 'whether', note: '"whether or not" → "whether"' },

  // ── Modal + actually ──────────────────────────────────────────────────────────
  { pattern: /\bcan actually\b/gi,   replacement: 'can',   note: '"can actually" → "can"' },
  { pattern: /\bcould actually\b/gi, replacement: 'could', note: '"could actually" → "could"' },
  { pattern: /\bwill actually\b/gi,  replacement: 'will',  note: '"will actually" → "will"' },
  { pattern: /\bdo actually\b/gi,    replacement: 'do',    note: '"do actually" → "do"' },

  // ── Drop "the" before comparative adjectives ──────────────────────────────────
  { pattern: /\bthe (higher|lower|greater|fewer|larger|smaller|longer|shorter|faster|slower)\b/gi, replacement: '$1', note: 'drop "the" before comparative adjective' },

  // ── Redundant relative openers ────────────────────────────────────────────────
  { pattern: /,\s*which means that\b/gi, replacement: ', meaning', note: '", which means that" → ", meaning"' },
  { pattern: /,\s*which means\b/gi,      replacement: ', meaning', note: '", which means" → ", meaning"' },

  // ── Hollow purpose / result phrases ──────────────────────────────────────────
  { pattern: /\bin order for\b/gi,           replacement: 'for',      note: '"in order for" → "for"' },
  { pattern: /\bso as to\b/gi,               replacement: 'to',       note: '"so as to" → "to"' },
  { pattern: /\bthe process of (\w+ing)\b/gi,replacement: '$1',       note: '"the process of Xing" → "Xing"' },
  { pattern: /\bthe act of (\w+ing)\b/gi,    replacement: '$1',       note: '"the act of Xing" → "Xing"' },

  // ── Filler connector ─────────────────────────────────────────────────────────
  { pattern: /\b(\w+) as well as\b/gi, replacement: '$1 and', note: '"X as well as" → "X and"' },
];

// ── Generator guidance ─────────────────────────────────────────────────────────
// Controls how the pipeline applies rules.
// NOTE: there is deliberately no minRetainRatio. Words on the removal lists are
// deleted no matter what; the only fallback is "never return an empty string".

const GENERATOR_GUIDANCE = {
  wholeWordOnly:       true,
  caseInsensitive:     true,
  cleanupWhitespace:   true,
  minLengthToOptimize: 5,
  collapseNewlines:    true,
};

// ════════════════════════════════════════════════════════════════════════════
// SWAPS — wordy → short. One line per result: "long | also long > short".
// ════════════════════════════════════════════════════════════════════════════
// Rules for adding a line:
//   • The meaning must be the same. Never swap an instruction verb (write, list, fix)
//     or a technical term for something looser.
//   • The short side must not cost a real tokenizer more than the long side. That is why
//     there is no "with > w/" or "without > w/o": shorter to read, not cheaper to send.
//   • "=" in front of the short side means "final": no later pass may delete it.
//   • Nothing after ">" means delete.
// Matched longest-first, together with REMOVAL_PHRASES. A swap wins over a removal.

const SWAP_PHRASES = `
  // Symbols
  not the same thing as | not the same as | is not the same as | is not the same thing as | isn't the same as | isn't the same thing as | are not the same as | aren't the same as | not equal to | is not equal to | isn't equal to | are not equal to | does not equal | doesn't equal | not equivalent to | is not equivalent to | is different from | are different from | is different than | differs from | differ from > =≠
  is not the same thing | isn't the same thing | are not the same thing | aren't the same thing | not the same thing > =≠
  is equal to | are equal to | is the same as | is the same thing as | are the same as | is equivalent to | are equivalent to | is identical to > ==
  is greater than or equal to | greater than or equal to | is more than or equal to > =≥
  is less than or equal to | less than or equal to | is smaller than or equal to > =≤
  is greater than | is larger than | is bigger than > =>
  is less than | is smaller than > =<
  leads to | lead to | resulting in | which leads to | which results in | that leads to | that results in > =→
  as well as | as well as the | along with | together with | in addition to | in conjunction with | in combination with | coupled with | combined with | accompanied by | and also | and additionally | and as well | plus also > and
  and or | and/or > =and/or

  // Same words, fewer of them
  exactly the same | the exact same | the very same | one and the same | exact same | same exact | exactly identical > =same
  so that | in such a way that | in a way that | in a manner that | such that | with the result that | to the point that > =so
  such as | such as for example | like for example | like for instance > =like
  for example | for instance | as an example | by way of example | to give an example > =e.g.
  that is to say | in other words | which is to say > =i.e.
  most important | most significant | most critical | most essential | most relevant | most crucial > =top
  the majority of | a majority of | the vast majority of | the greater part of | the bulk of > =most
  a large number of | a great number of | a huge number of | large numbers of | a significant number of | a considerable number of | a substantial number of | a great deal of | a good deal of | a large amount of | a significant amount of | a lot of | lots of | tons of | loads of | plenty of | a ton of | a wide variety of | a wide range of | a broad range of | a wide array of | a multitude of | a plethora of | a myriad of | a host of | an abundance of | a vast array of | a whole lot of > =many
  a variety of > =varied
  a number of | a range of | a series of | a handful of | a couple of | a selection of | an assortment of | a small number of | a few different | several different | various different | quite a few > =some
  a small amount of | a tiny amount of | a little bit of | a bit of > =a bit of
  all of the | all the different | all of the different | each and every one of the > all
  some of the | some of the different > some
  each and every | each of the | every single | each one of the | each individual > =every
  any and all > =all
  both of the | both of these > =both
  one of the > one of
  many of the > many
  most of the > most
  none of the > none of
  the rest of the | the remainder of the > =rest of
  the fact that | because of the fact that | due to the fact that | owing to the fact that | in light of the fact that | in view of the fact that | on account of the fact that | given the fact that | given that | seeing as | seeing that | considering that | considering the fact that | based on the fact that | for the reason that | the reason is because | on the grounds that | by reason of the fact that | as a result of the fact that | inasmuch as > =because
  in spite of the fact that | despite the fact that | regardless of the fact that | notwithstanding the fact that | even though | in spite of that > =although
  due to | owing to | on account of | because of the | as a result of | as a consequence of | thanks to | by virtue of | in light of | in view of | caused by > =due to
  in spite of | regardless of > =despite
  in the event that | in the event of | if it is the case that | if it turns out that | in the case that | in case of | in the case of | in a situation where | in situations where | in the situation where | in cases where | in a case where | in circumstances where | under circumstances where | in the case where | on the condition that | on condition that | under the condition that | provided that | providing that | as long as | assuming that | assuming > =if
  until such time as | up until | up to the point where | up until the point > =until
  unless and until > =unless
  whether or not | as to whether | the question of whether | the question as to whether > =whether
  the reason why | the reason that | the reasons why | the reasons that | the reason for which > =why
  the way in which | the ways in which | the way that | the manner in which | the process by which | the means by which | the method by which > =how
  the place where | the location where | the point at which | the place in which > =where
  the time when | the time at which | at the time that | at the time when | at such time as | on the occasion of | as soon as > =when
  the person who | the people who | those who | anyone who | the individual who > =who
  prior to | in advance of | previous to | preceding > =before
  prior to the start of > =before
  subsequent to | following on from | in the wake of > =after
  during the course of | in the course of | over the course of | throughout the course of | for the duration of | throughout the duration of | throughout the entire > =during
  while at the same time | at the same time as | at the same time that > =while
  in the near future | in the not too distant future > soon
  at a later date | at a later time | at some point in the future | at a future date > =later
  at all times | at any given time | on every occasion | each and every time | every single time | in all cases | in every case > =always
  every time that | each time that | any time that > =whenever
  on a daily basis | on a day to day basis | each day | every single day > =daily
  on a weekly basis > =weekly
  on a monthly basis > =monthly
  on a yearly basis | on an annual basis > =yearly
  on a regular basis | on a frequent basis | on a consistent basis > regularly
  on a case by case basis > =per case
  in order to | so as to | for the purpose of | for purposes of | with the aim of | with the goal of | with the intention of | with the objective of | with a view to | in an effort to | in a bid to | in an attempt to | with the purpose of | as a way to | as a means to | as a means of | in order that > to
  in order for | in the interest of | for the sake of > for
  i want to be able to | i need to be able to | i would like to be able to | i'd like to be able to | we want to be able to | we need to be able to >
  in order to be able to | to be able to | so as to be able to > to
  with regard to | with regards to | in regard to | in regards to | with respect to | in relation to | in reference to | with reference to | pertaining to | relating to | related to | concerning the matter of | regarding the matter of | on the subject of | on the topic of | in the matter of | in connection with | with relation to | as regards | having to do with | that has to do with | revolving around | centered around > =about
  in terms of | when it comes to | from the standpoint of | from the perspective of | from the point of view of > =on
  by means of | by way of | through the use of | with the help of | with the use of | by making use of | by using | making use of | with the aid of | by utilizing | via the use of > =using
  on the basis of | on the basis that | in accordance with | in line with | in keeping with | in compliance with | in conformity with | in agreement with | as per | according to | based upon > =per
  in the vicinity of | in close proximity to | in the neighborhood of | in proximity to | close to | adjacent to > =near
  in the midst of | in the process of > =during
  on top of > =on
  inside of > =inside
  outside of > =outside
  off of > =off
  in place of | as opposed to | rather than | instead of | in lieu of | as an alternative to > =not
  in the absence of | in the lack of > =without
  with the exception of | with the exception that | except for | apart from | aside from | excluding > =except
  in comparison to | in comparison with | compared to | compared with | as compared to | when compared to | when compared with | relative to | in contrast to | in contrast with > =vs
  write a comparison of | write a comparison between | create a comparison of | create a comparison between > =compare
  similar to | in the style of | in a similar way to | in the same way as | in the same way that | in a similar fashion to > =like
  in the form of | in the shape of | in the format of | in the role of > =as
  at the beginning of | at the start of | at the very beginning of > =at start of
  at the end of | at the very end of | at the conclusion of > =at end of
  on the other hand | by contrast | in contrast | on the contrary > =but
  as a result | as a consequence | for this reason | for that reason | because of this | because of that | for these reasons | that is why | that's why | which is why | this is why > =so
  with the exception > =except
  the first thing | the very first > =first
  a maximum amount of | a maximum number of > =max
  the maximum amount of | the maximum number of | the maximum > =max
  the minimum amount of | the minimum number of | the minimum > =min
  the amount of > =amount of
  the total number of | the overall number of > =total
  the number of > =number of
  half of the > half
  in the same way | in a similar way | in a similar fashion > =likewise

  // Verbs that hide in nouns
  make use of | makes use of > use
  made use of > used
  make a decision | make a decision about | make decisions about | come to a decision | reach a decision | arrive at a decision > decide
  come to a conclusion | reach a conclusion | draw a conclusion | draw conclusions | arrive at a conclusion > conclude
  take into consideration | take into account | give consideration to | take account of | give some thought to | give thought to | think about > consider
  taking into consideration | taking into account > considering
  takes into consideration | takes into account > considers
  provide an explanation for | provide an explanation of | give an explanation of | give an explanation for | offer an explanation of | offer an explanation for | provide a detailed explanation of | give a detailed explanation of | provide a clear explanation of > explain
  provide a description of | give a description of | write a description of | provide a detailed description of > describe
  provide a summary of | give a summary of | write a summary of | make a summary of | create a summary of | provide a brief summary of | write a brief summary of | provide a concise summary of | write a short summary of | give a brief summary of > summarize
  provide an overview of | give an overview of | provide a brief overview of | give a brief overview of | write an overview of > outline
  provide a list of | give a list of | make a list of | create a list of | write a list of | generate a list of | come up with a list of | provide me a list of | give me a list of | make me a list of | compile a list of | write down a list of | put together a list of > list
  provide an analysis of | perform an analysis of | conduct an analysis of | do an analysis of | carry out an analysis of | perform an analysis on | conduct an analysis on | perform an analysis > analyze
  provide a comparison of | make a comparison of | make a comparison between | give a comparison of | do a comparison of | do a comparison between > compare
  provide a translation of | give a translation of | do a translation of > translate
  provide an evaluation of | perform an evaluation of | conduct an evaluation of | make an assessment of | perform an assessment of | conduct an assessment of > evaluate
  provide a review of | conduct a review of | perform a review of | carry out a review of | do a review of > review
  provide an example of | give an example of | give me an example of > give example of
  provide examples of | give examples of | give some examples of | provide some examples of | give me some examples of > give examples of
  provide suggestions for | give suggestions for | offer suggestions for | make suggestions for | make a suggestion for | give me suggestions for | provide recommendations for | give recommendations for | make recommendations for > suggest
  provide recommendations | give recommendations | make recommendations | make a recommendation | give me recommendations | offer recommendations > recommend
  provide suggestions | give suggestions | offer suggestions | make suggestions > suggest
  provide support for | provide assistance to | provide help to | offer support to | offer help to | lend support to > support
  provide feedback on | give feedback on | give me feedback on | offer feedback on > critique
  conduct an investigation | conduct an investigation into | carry out an investigation | perform an investigation of > investigate
  conduct research on | carry out research on | do research on | do some research on | perform research on > research
  make changes to | make a change to | make modifications to | make a modification to | make alterations to | make adjustments to | make edits to > change
  make improvements to | make an improvement to > improve
  make corrections to | make a correction to > correct
  make an attempt to | make an effort to | make every effort to | do everything possible to > try to
  make reference to > mention
  make a note of | take note of | take notes on > note
  make a copy of > copy
  make a plan for | come up with a plan for | create a plan for | develop a plan for | put together a plan for > plan
  make a prediction about | make predictions about > predict
  make an argument for | make the case for > argue for
  make sure to | be sure to | make certain to | remember to | please remember to | please make sure to | please be sure to | do not forget to | don't forget to | please don't forget to | please do not forget to | always remember to >
  make sure that | make sure | be sure that | make certain that | make certain | see to it that | please ensure that | ensure that | please ensure | please make sure that | please make sure | please be sure that > ensure
  write me a | write me an | write me some | write for me | write me > write
  create me a | create me an | create for me | create me > create
  make me a | make me an | make for me | make me > make
  build me a | build me an | build for me | build me > build
  draft me a | draft me an | draft for me | draft me > draft
  generate me a | generate me an | generate for me | generate me > generate
  design me a | design me an | design me > design
  give me a | give me an | give me some | give me the | give me | provide me with | provide me with a | provide me with an | provide me with the | provide me a | provide me | send me a | send me > give
  show me a | show me an | show me the | show me > show
  tell me about | tell me more about | give me information about | give me info about | give me details about | give me some information about > explain
  makes sure that | makes sure | ensures that > ensures
  making sure that | making sure | ensuring that > ensuring
  have a look at | take a look at | take a quick look at | take a close look at > look at
  have a discussion about | have a conversation about | talk about | engage in a discussion about > discuss
  have an impact on | has an impact on | have an effect on | has an effect on | have an influence on | has an influence on > =affects
  have the ability to | has the ability to | have the capability to | has the capability to | have the capacity to | has the capacity to | have the option to | has the option to | is capable of | are capable of | is able to | are able to | be able to | will be able to | would be able to | have the opportunity to | is in a position to > =can
  was able to | were able to > =could
  is not able to | are not able to | is unable to | are unable to | will not be able to | won't be able to | not be able to | be unable to > =can't
  was not able to | were not able to | was unable to | were unable to > =couldn't
  have to | has to | need to | needs to | is required to | are required to | is supposed to | are supposed to | have got to | has got to | is obligated to | it is necessary to | it is necessary that | it is essential to | it is essential that | it is important to | it is important that | it is crucial to | it is crucial that | it is vital to | it is vital that | it is critical that | it is imperative that | it is mandatory to > =must
  will have to | will need to | would have to | would need to | you will have to | you will need to | you'll have to | you'll need to > =must
  may need to | might need to | may have to | might have to > =may
  do i need to | do i have to | do you need to | do you have to | do we need to | do we have to | do they need to | do they have to > =must
  do not have to | don't have to | does not have to | doesn't have to | do not need to | don't need to | does not need to | doesn't need to | is not required to | are not required to > =needn't
  is used for | are used for | is designed to | are designed to | is meant to | are meant to | is intended to | are intended to | serves to > =for
  is responsible for | are responsible for > =handles
  is composed of | is comprised of | consists of | is made up of | are made up of | is made of > =has
  is located in | is situated in | is found in | are located in > =in
  is related to | are related to > =about
  is based on | are based on > =from
  gives you the ability to | allows you to | enables you to | lets you | makes it possible to | makes it possible for you to > =lets you
  make it possible to > =allow
  allows users to | enables users to > =lets users
  allow users to | enable users to > =let users
  get rid of | do away with > remove
  come up with | put together | think of > create
  find out | figure out > find
  look into > investigate
  look for | search for | try to find | be on the lookout for > =find
  carry out > do
  point out | call attention to | draw attention to > note
  read through | look over | look through > review
  set up > =set up
  get in touch with | reach out to | get in contact with > contact
  deal with | take care of > handle
  keep track of | keep an eye on | stay on top of > track
  give rise to | bring about > cause
  put an emphasis on | place an emphasis on | place emphasis on | put emphasis on | with an emphasis on | with a focus on | focusing on | with a particular focus on | with special attention to | paying attention to | pay attention to | pay close attention to | pay special attention to | focus on | place a focus on | concentrate on > =focus:
  dive into | delve into | dig into | take a deep dive into > explore
  break down > =break down
  expand on | expand upon | elaborate on | elaborate upon | go into more detail about | go into detail about | go into more detail on > expand
  serve as | serves as | function as | functions as > =as
  is a type of | is a kind of | is a sort of > =is a
  what is the best way to | what's the best way to | what is the easiest way to | what would be the best way to | what are the best ways to | how do i | how can i | how would i | how should i | how could i | how can we | how do we | how should we | how do i go about | how to go about > =how to
  what are some of the | what are some | what are the different | what are the various | what are the main | what are the > =list
  what are some ways to | what are ways to > =ways to
  what is the difference between | what's the difference between | what are the differences between | what are the main differences between | what are the key differences between > =difference between
  explain the difference between | explain the differences between | describe the difference between | describe the differences between | tell me the difference between | explain the main differences between | give me the difference between > =compare
  what is the meaning of | what's the meaning of | what is meant by | what do you mean by > =define
  what is the reason for | what are the reasons for | what's the reason for | what is the cause of > =why
  why is it that > =why
  is there a way to | is there any way to | is there some way to > =how to
  can you explain | could you explain | please explain how | can you describe how > explain
  in a professional tone | in a professional manner | using a professional tone | with a professional tone | in a professional way > =professional tone
  in a formal tone | in a formal manner | using a formal tone > =formal tone
  in a friendly tone | in a friendly manner | using a friendly tone > =friendly tone
  in a casual tone | in a casual manner | using a casual tone > =casual tone
  in bullet points | in bullet point form | as bullet points | as a bulleted list | in the form of a bulleted list | in the form of bullet points | using bullet points | in bullet form | as a bullet point list | in a bulleted list > =as bullets
  in table format | in a table format | in the form of a table | in tabular form | in tabular format | as a table | in a table > =as table
  in json format | in the form of json | formatted as json | in a json format > =as json
  in markdown format | using markdown format | formatted in markdown | formatted as markdown > =in markdown
  in list format | in the form of a list | in list form > =as list
  in chronological order > =chronologically
  in alphabetical order > =alphabetically
  in the following format | using the following format | following this format | in the format below | with the following format > =as below
  the following day > =next day
  the following week > =next week
  the following year > =next year
  would you rather > =would you rather
  the state of the art > =best
  the following | as follows | listed below | given below | shown below | provided below | mentioned below | described below | outlined below > =below
  answer the following question | answer the following questions | answer the question below | answer the questions below | answer this question | answer these questions > =answer:
  i will provide you with | i will provide | i will give you | i will be giving you | i'll provide you with | i'll provide | i'll give you | i am going to give you | i'm going to give you | i will share | i will send you | i will supply > =i'll give
  you will be provided with a | you will be given a | you will receive a | you are provided with a | you are given a | you have been given a | you will be provided with an | you will be given an | you will receive an | you are given an | you have been given an | you will be provided with the | you will be given the | you will receive the | you are given the | you have been given the | you will be given some | you are given some > =given:
  the given | the provided | the supplied | the following given | the following provided >
  based on | based off | based off of | on the basis of the > =from
  do not > =don't
  does not > =doesn't
  did not > =didn't
  will not > =won't
  should not > =shouldn't
  would not > =wouldn't
  could not > =couldn't
  can not | cannot > =can't
  web application | web based application > web app
  mobile application | phone application > mobile app
  desktop application > desktop app
  software application > app
  web applications > web apps
  mobile applications > mobile apps
  desktop applications > desktop apps
  software applications > apps
  artificial intelligence > =AI
  machine learning > =ML
  natural language processing > =NLP
  user interface > =UI
  user experience > =UX
  search engine optimization > =SEO
  frequently asked questions > =FAQ
  key performance indicators > =KPIs
  application programming interface > =API
  large language model > =LLM
  large language models > =LLMs
  command line interface | command-line interface > =CLI
  object oriented programming | object-oriented programming > =OOP
  return on investment > =ROI
  pull request > =PR
  pull requests > =PRs
  operating system > =OS
  question and answer | questions and answers > =Q&A
  pros and cons | advantages and disadvantages | benefits and drawbacks | strengths and weaknesses > =pros/cons
  do's and don'ts | dos and don'ts > =do's/don'ts
  black and white > =black/white
  research and development > =R&D
  terms and conditions > =terms
  web development > =web dev
  software development > =software dev
  software developer | software engineer > =software dev
  i will tell you | i'll tell you > =i'll tell
  my first request is | my first question is | my first suggestion request is | my first task is | my first sentence is | my first command is > =first:
  here is the | here are the | here's the | here is my | here are my | here's my | below is the | below are the | below is a | below is my | here is a | here's a | here is an | here are some | below are some >
  you should never | you must never > =never
  you should not | you must not | you shouldn't | you mustn't | you are not allowed to | you are not to | you will not | you won't > =don't
  you should only | you must only | you will only | you can only | you are only allowed to > =only
  you should always | you must always > =always
  the response should be | the answer should be | the output should be | your response should be | your answer should be | your output should be | the response must be | the output must be | your response must be | your answer must be | the result should be | the final output should be > =output:
  the response should | the answer should | the output should | your response should | your answer should | your output should | your response must | your answer must | the output must > =output must
  the word count should be | the length should be | with a length of | with a word count of > =length:
  no longer than | not longer than | not exceeding | not to exceed > =max
  a step by step guide to | a step by step guide on | a step by step guide for | a step-by-step guide to | a step-by-step guide on | a step-by-step guide for | step by step instructions for | step-by-step instructions for | step by step instructions on | step-by-step instructions on > =steps for
  do not include any | don't include any | do not include | don't include | do not add any | please do not include > =no
  do not use any | don't use any | do not make use of > =no
  without using any | without using | without the use of > =without
  leave out | leaving out > =omit
  from the beginning to the end | from beginning to end | from start to finish > =fully
  first and foremost > first
  the use of > =using
  the importance of > =importance of
  the concept of | the idea of | the notion of | the topic of | the subject of | the practice of | the process of | the act of | the task of | the art of | the phenomenon of >
  a total of >
  a list with > =list with
  the role of > =role of
  i'd love it if it | i would love it if it | i'd like it if it | i would like it if it | it would be nice if it | it would be great if it > =should
  as quickly as possible | as fast as possible | as soon as possible > =asap
  as short as possible > =shortest
  as long as possible > =longest
  as simple as possible > =simplest
  is considered to be | is considered | are considered to be | are considered | is regarded as | is known as | are known as > =is
  can be used to | could be used to | can be used for | may be used to > =for
  should be able to > =can
  there is no | there are no | there isn't any | there aren't any > =no
  there is a | there are a | there is an | there are some | there is | there are >
  that has a | that has an | that have a | that have an | which has a | which has an | who has a | who has an | which have a | who have a | that has the | which has the > =with
  that has no | that have no | who has no | who have no | which has no > =without
  that can | which can | that could > =that can
  it also | they also >
  up to date > =current
  state of the art > =best
  high quality | high-quality > =quality
  a large scale > =large
  user friendly | user-friendly > =easy
  easy to use > =easy
  in detail | in great detail | in full detail | in more detail | in depth | in great depth > =in detail
  back and forth > =both ways
  now and then | once in a while | every so often | from time to time > =sometimes
  at least once > =≥1x
  at the same time | all at once | simultaneously > =together
  one by one | one at a time | one after another | one after the other > =singly
  more and more > =increasingly
  over and over | over and over again | again and again > =repeatedly
  no one | not a single person > =nobody
  human beings > people
  time frame | time period | period of time | amount of time | span of time > =time
  past experience | prior experience | previous experience > experience
  past history | previous history > history
  future plans > plans
  end result | final result | final outcome | end product | net result > result
  final conclusion > conclusion
  basic fundamentals | basic essentials > basics
  necessary requirements | essential requirements > requirements
  true facts | actual facts > facts
  completely eliminate | totally remove | entirely remove | completely remove > remove
  completely finish | fully complete > finish
  combine together | merge together | join together | blend together | mix together > combine
  connect together | link together > connect
  gather together | collect together > gather
  collaborate together | cooperate together | work together > =collaborate
  return back | revert back > return
  refer back > refer
  reply back | respond back | answer back > reply
  repeat again | reiterate again > repeat
  continue on | proceed forward > continue
  plan ahead | advance planning > plan
  brief summary | short summary > =summary
  null and void > void
  true and accurate > =accurate
  full and complete > =full
  first and only | one and only > =only
  safe and secure > =secure
  clear and obvious > =clear
  personal opinion > opinion
  personal belief > belief
  general consensus | consensus of opinion > consensus
  close proximity > =near
  free gift > gift
  over exaggerate > exaggerate
  approximately about | roughly around > =about
  absolutely essential | absolutely necessary > =required
  absolutely certain > =certain
  completely free | absolutely free | free of charge > =free
  still remains > remains
  still continues > continues
`;

// Verbs: "long:short" gives every form (utilize, utilizes, utilized, utilizing). Irregular
// or doubled forms follow as :past:ing.
const SWAP_VERBS = `
  utilize:use utilise:use demonstrate:show purchase:buy:bought commence:start initiate:start
  terminate:end facilitate:ease endeavor:try:tried endeavour:try:tried
  ascertain:find:found necessitate:need elucidate:explain expedite:speed:sped
  accomplish:do:done assist:help obtain:get:got:getting acquire:get:got:getting
  retain:keep:kept preserve:keep:kept maintain:keep:kept indicate:show illustrate:show
  depict:show showcase:show provide:give:given:giving require:need inform:tell:told
  possess:have:had:having eliminate:remove discontinue:stop:stopped:stopping
  cease:stop:stopped:stopping modify:change alter:change enhance:improve ameliorate:improve
  construct:build:built examine:check inspect:check verify:check scrutinize:check
  investigate:study:studied emphasize:stress emphasise:stress comprehend:grasp
  anticipate:expect reside:live disseminate:spread:spread incorporate:add
  establish:set:set:setting formulate:form accumulate:gather attain:reach
  transmit:send:sent dispatch:send:sent respond:reply:replied relocate:move
  replicate:copy:copied rectify:fix remedy:fix repair:fix diminish:cut:cut:cutting
  enumerate:list delineate:outline contemplate:consider attempt:try:tried
`;

// Nouns: "long:short" gives singular and plural.
const SWAP_NOUNS = `
  advertisement:ad methodology:method functionality:feature objective:goal
  residence:home modification:change alteration:change utilization:use usage:use
  opportunity:chance advantage:benefit drawback:con disadvantage:con commencement:start
  demonstration:demo photograph:photo telephone:phone examination:exam laboratory:lab
  repository:repo specification:spec automobile:car occupation:job profession:job
  technique:method characteristic:trait consequence:result
  timeframe:time quantity:amount conversation:chat corporation:company
  organization:org organisation:org administrator:admin representative:rep introduction:intro
`;

// Words with one form.
const SWAP_WORDS = `
  additional:extra numerous:many various:many diverse:varied sufficient:enough adequate:enough
  regarding:about concerning:about information:info documentation:docs configuration:config
  database:DB databases:DBs versus:vs maximum:max minimum:min
  subsequently:then subsequent:next 
  frequently:often occasionally:sometimes throughout:across upon:on amongst:among whilst:while
  towards:toward entire:whole appropriate:fitting suitable:fitting necessary:needed
  essential:needed mandatory:required straightforward:simple uncomplicated:simple
  complicated:complex detrimental:harmful substantial:big considerable:big enormous:huge
  gigantic:huge tremendous:huge rapid:fast expeditious:fast inexpensive:cheap
  challenging:hard difficult:hard effortless:easy concise:short succinct:short
  contemporary:modern comparable:similar smartphone:phone television:TV everybody:everyone
  somebody:someone anybody:anyone alongside:beside mathematics:math mathematical:math
  advertising:ads nah:no guidelines:rules guideline:rule atmosphere:mood perspective:view
  incorrect:wrong terminology:terms sophisticated:advanced unnecessary:unneeded expertise:skill
  technology:tech technologies:tech technological:tech individuals:people experienced:skilled
  commonly:often instructions:steps
`;

// More words that only pad. Same treatment as REMOVAL_WORDS.
const MORE_REMOVAL_WORDS = `
  personally importantly   carefully   
     smoothly seamlessly strategically meticulously diligently
  thoughtfully concisely comprehensively extensively intricately vividly uniquely inherently
  intrinsically invariably undeniably unquestionably indisputably interestingly surprisingly
  unfortunately fortunately luckily sadly noticeably markedly strikingly exceedingly
  tremendously profoundly vastly overly merely sheer downright outright aforementioned
  abovementioned hereby herein thereof therein overarching noteworthy world-class top-notch
  first-rate best-in-class next-level game-changing groundbreaking mind-blowing eye-catching
  jaw-dropping breathtaking magnificent marvelous phenomenal spectacular splendid fabulous
  incredible extraordinary remarkable exceptional impressive stunning gorgeous exquisite
  invaluable indispensable well-crafted well-written well-structured well-organized
  thought-provoking attention-grabbing visually-appealing easy-to-understand easy-to-read
  easy-to-follow super-detailed highly-detailed err erm uhh umm hmmm ahem lol lmao haha hahaha
  omg btw tbh imo imho fyi idk ngl yup yea yeh gotcha welp dude bro buddy folks
`;

// Number words. "one" stays: it is usually not a count ("the one that broke").
const NUMBER_WORDS = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

// Ask-wrappers, built by combining the pieces: every opener with every middle.
const WRAPPERS = [
  ['could you|can you|would you|will you|could u|can u|if you could|if you can|i want you to|i need you to|i would like you to|i\'d like you to|i was hoping you could|i was wondering if you could|i am hoping you can|i\'m hoping you can|i would appreciate it if you could|i\'d appreciate it if you could|it would be great if you could|it\'d be great if you could|it would be nice if you could|it would be helpful if you could|it would be awesome if you could|it would be amazing if you could|i would love it if you could|i\'d love it if you could|do you think you could|do you think you can|is there any chance you could|any chance you could|is it possible for you to|would it be possible for you to|would you be able to|are you able to|you should|i am asking you to|i\'m asking you to|your task is to|your job is to|your goal is to|your role is to|your mission is to|your objective is to|your responsibility is to|the goal is to|the task is to|the objective is to|the aim is to|please',
    '|please|kindly|possibly|maybe|perhaps|just|also|then|now|quickly|help me|help me to|please help me|please help me to|kindly help me|help me out and|try to|please try to|go ahead and|please go ahead and|take a moment to|take some time to|please also|also please|be so kind as to|be kind enough to|do me a favor and|please just|just please'],
  ['i want to|i need to|i would like to|i\'d like to|i am trying to|i\'m trying to|i am looking to|i\'m looking to|i am hoping to|i\'m hoping to|i was hoping to|i was trying to|i have been trying to|i\'ve been trying to|i wanna|i wish to|i am planning to|i\'m planning to|i plan to|we want to|we need to|we would like to|we\'d like to|we are trying to|we\'re trying to|we are looking to|we\'re looking to',
    '|please|just|also|really|basically|first|maybe|quickly'],
  ['i am|i\'m|i was|we are|we\'re|i\'ve been|i have been',
    'looking for|searching for|looking for some|in need of|in search of|looking for a|looking for an|looking for the'],
];

// Verbs a step or an order starts with. Used to tell "then write a test" (a step) from
// "the then president" or "next week". Not a removal list: these always stay.
const ACTION_VERBS = `
  accept add adjust align allow analyze annotate answer apply arrange ask assess assign attach avoid
  bake begin boil book break brainstorm browse build buy calculate call capture categorize change
  check choose clarify classify clean clear click close code collect combine compare compile complete compose
  compute conclude configure confirm connect consider construct continue convert cook copy correct count
  cover create critique crop cut debug decide define delete deliver demonstrate deploy describe design detect
  determine develop diagnose discuss display divide do document double download draft draw drop
  edit eliminate email encode end ensure enter estimate evaluate examine exclude execute expand explain
  explore export extract fetch fill filter find finish fix flag focus fold follow format formulate gather
  generate get give go group guide handle help highlight identify illustrate implement import improve
  include incorporate indicate insert inspect install integrate interpret introduce investigate join
  keep label launch learn leave let link list load locate log look loop make map mark match measure
  mention merge migrate mix modify monitor move multiply name note open optimize order organize outline
  output parse paste perform pick place plan plot point post pour practice predict prepare present
  press print prioritize process produce propose prove provide publish pull push put quote rank rate
  read rebuild recommend record redo reduce refactor refine remove rename render repeat replace reply
  report request research reset resize resolve respond restart restore return reverse review revise
  rewrite rotate round run save say scan schedule score search section select send separate serve set
  share shorten show sign simplify sketch solve sort specify split start state stop store structure
  study submit subtract suggest summarize sum switch take talk tell test track train transform
  translate treat try turn type update upload use validate verify view visit visualize wait walk
  wash watch wrap write
`;

// "of" goes after these: "history of Rome" → "history Rome".
const OF_HEADS = `
  list lists set sets series types type kinds kind sorts forms examples example history overview
  summary summaries explanation description analysis review reviews outline table benefits benefit
  causes cause effects effect impact impacts importance role advantages disadvantages pros cons
  definition meaning purpose features number numbers amount amounts total level levels
  pair pairs piece pieces group groups collection range variety names name details detail
  copy copies version versions title titles price prices cost costs size sizes shape length width
  height weight color colors knowledge understanding stages steps phases symptoms signs
  aspects parts elements context story tone format quality contents section value values facts idea ideas way ways source sources components basics fundamentals principles rules
  comparison breakdown timeline picture pictures image images photo photos video videos
  most many some all both each few none several
`;

// Action verbs that are nouns just as often ("first name", "next step"). After a bare
// "first" or "next" they do not start a step.
const NOUN_TOO = `
  name plan step page draft order run test point place start group set question rank score state
  structure type update sample search list note design model book break call change check code
  copy count cover cut display document email end estimate export filter focus format guide help
  import label link load look map mark match measure move move paste post present press print process
  produce prompt question quote read record release report request research review round schedule section
  show sign stop store study switch talk track turn upgrade upload use view visit walk watch wrap
  answer attempt build click drop edit fix level name part serve share table test try wash
`;

// ════════════════════════════════════════════════════════════════════════════
// TYPOS — misspelled → correct
// ════════════════════════════════════════════════════════════════════════════
// TYPO_WORDS are correctly spelled everyday words. The optimizer works out the usual slips
// for each one (two letters swapped, one missing, one doubled, a wrong vowel) and maps them
// back, about 26,000 in all. TYPO_SKIP lists slips that are a real word, name or brand
// somewhere ("form" is not a slip of "from"), so those are left alone. After changing
// TYPO_WORDS, run: node extension/test/typo-skip.js <word list> [more lists]
// TYPO_PAIRS are the misspellings that no simple slip explains.

const TYPO_WORDS = `
  about above absolutely accept access accident according account accurate achieve across action activities
  activity actually addition address advantage advertisement advice affect after afternoon again against agreement
  algebra algorithm allergic allergy almost already although always amateur amazing among amount analysis analyze
  ancient animal animation another answer answers anxiety anything apartment apparent appear application
  applications appreciate appropriate approximately architecture argument argumentative arguments around array
  arrays article articles assignment assistance asynchronous attached attention attribute attributes audience
  authentication author automatically available average background balance basically bathroom beautiful because
  become bedroom before beginner beginning behavior behind believe beneath benefit between beyond bibliography
  biology birthday boolean branch breakfast brilliant browser budget budgeting building business businesses butter
  button buttons calculate calculus calendar calories campaign candidate candidates cannot cardio career category
  certain challenge change chapter chapters character characters cheese chemistry chicken children chocolate
  choose cinematic citation citations citizen civilization class classes classroom clearly client clients climate
  coffee colleague college colorful column columns comfortable coming comment commercial commit commitment
  committee common communication community companies company compare comparison compatible competition compile
  compiler complete completely complicated component components computer concept concise conclusion concurrent
  condition conference configuration conflict congress connection conscious consider consistent constitution
  contain container content context continue contract control convenience conversation convert correct correctly
  countries country countryside couple course create creating creative criticism current currently customer
  customers database databases debate debug debugging decide decimal decision decrypt default definitely
  definition delete delicious deliver democracy dependent deploy deployment depression derivative describe
  description design desperate dessert detail detailed develop developer development device diagnosis dialogue
  dictionary difference different difficult dinner director disappear disappoint discuss discussion disease
  division docker document documentation download during economics economy editor education effect effective
  efficient either election electrical element elements email emails embarrass emphasis employee employees
  encrypted encryption endpoint endpoints engine engineer engineering english enough ensure entire environment
  equation equations equipment error especially essay essays essential estimate every everyone everything evidence
  exactly example examples excellent except exception exceptions exercise exercises existence expect expensive
  experience experiment explain explaining explanation expression extension extremely familiar families family
  famous favorite feature features february feedback field figure finally finance financial finish first following
  footer foreground foreign format forward fraction framework freedom frequently friend friendly friends function
  functions furniture further future garden garlic generate generation genuine geography geometry gluten
  government gradient grammar graph grateful greeting group guarantee guidance guide happen happened happy
  headache header height helpful herself himself history holiday homework hospital however hundred hypothesis
  identify illustration image imagine immediately implement implementation important impossible improve
  improvement include including increase incredible independence independent index indexes individual industry
  information ingredient ingredients initial injury inside insomnia instead instruction instructions insurance
  integer integers integral integrate intelligence intelligent interest interested interesting interface
  international internet interview introduce introduction invest investment investor invoice involve issue itself
  javascript jewelry journal journey judgment kitchen knowledge laboratory landlord landscape language languages
  laptop latency laugh layout learn learning lecture leisure length lesson lessons letter libraries library
  license lighting likely limited listen literature little local location machine maintain maintenance making
  manage management manager marketing material mathematics maximum meaning measure median medical medicine
  medieval medium meeting meetings member mention merge message messages method methods middle migration million
  minimalist minimum minute mission mistake mobile model modern module modules money monitor month morning
  mortgage mother mountain movie multiple multiplication multiply muscle museum myself narrative natural
  navigation necessary neighbor neither network never normal nothing notice notification number nutrition object
  objective objects obvious occasion occasionally occurred offer office often onion online opinion opportunity
  opposite optimization optimize optimized option order organization organize original other otherwise ourselves
  outline output outside overall package packages paragraph paragraphs parallel parameter parameters parent
  parliament particular particularly password pattern payment payments people percentage perfect perform
  performance perhaps period permission person personal perspective persuade persuasive phone photo photograph
  photorealistic photosynthesis phrase physical physics picture piece pipeline plagiarism planet platform please
  plumbing point policy political popular portrait position positive possess possible possibly potato potatoes
  potential practical practice prefer preferably present presentation presents president pretty previous price
  primary principle privilege probability probably problem problems process processing produce product production
  products professional professor profile program programming progress project promise promotion prompt
  pronunciation proper properly properties property protect protein provide provided psychology public publicly
  published purchase purpose python quality quarter queries query question questions quick quickly quite random
  rather reading realistic really reason reasonable receipt receive received recent recently recipe recipes
  recognize recommend recommendation recruiter refactor reference region regular related relationship relevant
  religious remember remove renovation repeat replace reply report repository represent request requests require
  required requirement research resource respect respond response responses responsible responsive restaurant
  result resume return revenue review revolution rhythm running runtime salary sample sanitize saturday saving
  savings scenario schedule schedules schema school science scientific scientist screen script search second
  secret section security sentence sentences separate separately sequence series serious server servers service
  services session several shadow short should shoulder sidebar similar simple simply since single situation
  sleeping small social software solution solutions something sometimes source speak special specific specifically
  speech spelling standard start statement station statistics still stocks story straight strategy strength stress
  stretching string strings strong structure struggle student students studying subject subtraction success
  successful successfully suggest suggestion summaries summarize summary supposed surprise survey symptoms
  synchronous syntax system table tables target taxes teacher teachers teaching technical technique technology
  television temperature template tenant testing texture thank thanks their themselves theory therapy there
  therefore thesis thing think thorough though thought thousand through throughout throughput together tomato
  tomatoes tomorrow tongue tonight touch toward traditional traffic training transfer transition translate
  translation transparent travel traveler traveling travelling treatment trouble twelfth typescript typical
  typically under understand understanding unfortunately unique universe university unless until update upgrade
  useful usually vacation vacations valid validate validation valuable value variable variables various vegan
  vegetable vegetarian vehicle version vibrant video village visual vitamins vocabulary volume weather website
  wedding wednesday weekend weight weird welcome whether which while whole window without woman women wonder
  wonderful working workout world would write writing written wrong yesterday younger yourself
`;

const TYPO_PAIRS = `
  teh:the hte:the thhe:the adn:and anf:and taht:that thta:that thsi:this tihs:this
  htis:this thier:their theyre:they're yuo:you yoru:your youre:you're waht:what whta:what wich:which whcih:which
  wiht:with wih:with witht:with wuth:with  ofr:for
  jsut:just hvae:have ahve:have haev:have liek:like lkie:like
  wnat:want knwo:know konw:know tkae:take maek:make mkae:make nto:not
  dont:don't doesnt:doesn't didnt:didn't isnt:isn't arent:aren't wasnt:wasn't werent:weren't
  wouldnt:wouldn't shouldnt:shouldn't couldnt:couldn't hasnt:hasn't havent:haven't hadnt:hadn't
  
  alot:a_lot atleast:at_least aswell:as_well infact:in_fact eachother:each_other
  incase:in_case abit:a_bit noone:no_one thankyou:thank_you
  definatly:definitely definitly:definitely definetly:definitely
  definately:definitely definetely:definitely defenitely:definitely
  recieve:receive recieved:received recieving:receiving reciept:receipt beleive:believe
  acheive:achieve acheived:achieved acheivement:achievement wierd:weird peice:piece
  freind:friend freinds:friends seperate:separate seperately:separately seperated:separated
  occured:occurred occuring:occurring occurence:occurrence refered:referred refering:referring
  untill:until begining:beginning tommorow:tomorrow tommorrow:tomorrow tomorow:tomorrow
  goverment:government enviroment:environment wether:whether wheather:weather
  neccessary:necessary neccesary:necessary necesary:necessary necessery:necessary
  accomodate:accommodate acommodate:accommodate accomodation:accommodation
  embarass:embarrass embarassing:embarrassing existance:existence persistant:persistent
  consistant:consistent independant:independent relevent:relevant priviledge:privilege
  arguement:argument knowlege:knowledge knowledgable:knowledgeable
  langauge:language langauges:languages languge:language grammer:grammar gramar:grammar
  sentance:sentence sentances:sentences paragragh:paragraph paragrah:paragraph
  expecially:especially explaination:explanation explanaton:explanation pronounciation:pronunciation
  maintainance:maintenance maintenence:maintenance rythm:rhythm resturant:restaurant
  restaraunt:restaurant calender:calendar catagory:category catagories:categories
  collegue:colleague comparision:comparison concious:conscious curiousity:curiosity
  decison:decision desicion:decision developement:development devlopment:development
  diffrent:different diffrence:difference dissapear:disappear dissapoint:disappoint
  dissapointed:disappointed excercise:exercise exersise:exercise experiance:experience
  familar:familiar febuary:february foriegn:foreign fourty:forty futher:further
  gaurd:guard gaurantee:guarantee garantee:guarantee gurantee:guarantee guidence:guidance
  happend:happened happeneing:happening hieght:height heigth:height immediatly:immediately
  immediatley:immediately incorperate:incorporate intresting:interesting intrested:interested
  intrest:interest interupt:interrupt lenght:length lisence:license libary:library
  litterally:literally mispell:misspell mispelled:misspelled nieghbor:neighbor nineth:ninth
  noticable:noticeable occassion:occasion occassionally:occasionally oppurtunity:opportunity
  oppertunity:opportunity paralel:parallel peform:perform perfom:perform posession:possession
  possable:possible potatos:potatoes tomatos:tomatoes prefered:preferred probaly:probably
  probally:probably prolly:probably proffesional:professional profesional:professional
  proffessional:professional proffesor:professor publically:publicly realy:really
  recomend:recommend reccomend:recommend reccommend:recommend recomendation:recommendation
  reccomendation:recommendation reccomendations:recommendations recomendations:recommendations
  refrence:reference relize:realize responsable:responsible responce:response
  scedule:schedule shedule:schedule sieze:seize similiar:similar similer:similar
  sincerly:sincerely speach:speech stategy:strategy strenght:strength sucess:success
  succesful:successful sucessful:successful successfull:successful succesfully:successfully
  sucessfully:successfully suprise:surprise supprise:surprise teh:the temperture:temperature
  tounge:tongue truely:truly unfortunatly:unfortunately usefull:useful vaccum:vacuum
  vegatable:vegetable wellcome:welcome writting:writing writen:written yeild:yield
  algorythm:algorithm algorithim:algorithm algoritm:algorithm databse:database datbase:database
  fucntion:function funtion:function funciton:function functon:function functoin:function
  varible:variable varable:variable varaible:variable paramter:parameter parmeter:parameter
  paramater:parameter arguemnt:argument retrun:return retrive:retrieve retreive:retrieve
  repsonse:response reponse:response requets:request reqeust:request implment:implement
  implmentation:implementation implemention:implementation dependancy:dependency
  dependancies:dependencies compatability:compatibility performace:performance
  perfomance:performance authentification:authentication authetication:authentication
  authenication:authentication componenet:component compnent:component componet:component
  enviorment:environment enviornment:environment configuraton:configuration
  intialize:initialize initalize:initialize lable:label stucture:structure strucutre:structure
  tempalte:template templete:template upate:update udpate:update usualy:usually vaild:valid
  javscript:javascript javascipt:javascript pyhton:python phyton:python websit:website
  webiste:website wesbite:website excell:excel feasability:feasibility availible:available
  avalible:available availabe:available availible:available availiable:available
  summerize:summarize sumarize:summarize sumary:summary
  anaylsis:analysis anaylze:analyze anaylsis:analysis anlaysis:analysis analize:analyze
  analsis:analysis expalin:explain explian:explain exaplain:explain exlpain:explain explane:explain
  discribe:describe desribe:describe decribe:describe discription:description desciption:description
  descripton:description genrate:generate genarate:generate creat:create craete:create
  wirte:write wrtie:write wriet:write rwite:write transalte:translate tranlsate:translate
  tranlate:translate translte:translate imporve:improve improove:improve
  questoin:question quesiton:question quastion:question qustion:question anwser:answer
  awnser:answer answere:answer anser:answer asnwer:answer pleae:please pelase:please
  plase:please plaese:please pls:please plz:please plese:please thnks:thanks thansk:thanks
  thx:thanks helo:hello hlep:help hepl:help exmaple:example exampel:example examle:example
  exmples:examples bussiness:business buisness:business busines:business bizness:business
  vocabulery:vocabulary homwork:homework hoemwork:homework assigment:assignment
  asignment:assignment essey:essay presentaion:presentation presention:presentation
  marketting:marketing advertisment:advertisement stratagy:strategy statergy:strategy
  usre:user uesr:user shoudl:should shuold:should shold:should woudl:would wuold:would coudl:could
  cuold:could becuase:because becasue:because becuse:because becouse:because beacuse:because
  cuz:because coz:because thru:through tho:though thouroughly:thoroughly
  throught:through somthing:something smth:something sth:something everthing:everything
  evrything:everything anythign:anything nothign:nothing peopel:people poeple:people ppl:people
  frist:first fisrt:first scond:second thrid:third lastest:latest agian:again agin:again
  allways:always alwasy:always alwyas:always allready:already arround:around befor:before
  beofre:before betwen:between bewteen:between diffcult:difficult dificult:difficult
  eazy:easy easly:easily finaly:finally follwing:following folowing:following
  fowarding:forwarding foward:forward
  includ:include inculde:include incldue:include infomation:information
  informations:information infromation:information knowleged:knowledge litle:little litte:little
  minuts:minutes mintues:minutes moeny:money mroe:more
  nubmer:number numbr:number orignal:original orginal:original
  parrallel:parallel passowrd:password pasword:password perosn:person persue:pursue
  possiblity:possibility porblem:problem probelm:problem problme:problem problam:problem
  proccess:process procces:process prodcut:product porduct:product progam:program
  programing:programming proyect:project porject:project projcet:project
  promt:prompt propmt:prompt promts:prompts prompot:prompt recepie:recipe recipie:recipe
  recipies:recipes repeatly:repeatedly shcool:school scool:school sceince:science
  sience:science scientifc:scientific serach:search seach:search sepcific:specific
  specifc:specific spesific:specific shoud:should simplfy:simplify simpel:simple
  soultion:solution soluton:solution solustion:solution studnet:student studens:students
  studnets:students suggets:suggest sugestion:suggestion suggesiton:suggestion
  techincal:technical technicly:technically thigns:things thign:thing tihng:thing
  thsoe:those thees:these tje:the togehter:together togther:together tehn:then
  undrestand:understand understnad:understand understad:understand undertsand:understand
  verison:version vidoe:video viedo:video wokr:work owrk:work wrok:work wroking:working
  yera:year yaers:years yesturday:yesterday
`;

const TYPO_SKIP = `
  abot abou abut acces accurata accurati accurato actin acton adress afer affet agai agan agin agrement alays alergic
  algebre algebru algera algoritm allergi allways almos alway amater amatur amon amont amunt analyses ancien anima
  animaation anser answer anther anwer aout aparent apartmen appar appea apper application appropriata appropriati
  appropriato apreciate aray argumen argument argumentatie aroud aroun arra arras array arry article ater ation atribute
  attache attribue attribut attribute attributi attributo attributs audienci autor avantage avice aways ballance
  beatiful becom beginne belive bilance biolog bowser brach brillant brower browse budet budge buget buisness busines
  bussiness buter buton butte butto button calcolate calculat calculs calenda calender calorias calorie calorise campare
  candidat candidata candidatas candidate candidati candidato candidatos candidats canot capter caracter cardi cardo
  carer carrect cass casses cerate ceratin challange chane chang chapter character chater checken chocken chocolat chose
  citation clas clases classe classis cleary client climat clint clints coffe colege collage collega collegi colum
  column coment comercial comfortabel comin comit commet commi comming commo comon compan companie compar compara
  compari compatibel compere compete compie compila compilar compile compleet complet completa completi completo
  complicate complier componen component compony compre compter comptible compute comunity concious concis concisa
  conciso concurent conferrence conflit congres consistant consisten contact contant conten contenue contin contine
  continu continua continui continuo continuu contrat contro contry cooming copile corect corrent corse cotation coule
  counties county coupe coure coures cours couse covert crate crating creat creatie creatin creativ creativa creativi
  creativo creer crete curent currant curse curtain customer databas database databuses debagging debat debatte debu
  decid decima definately deice deign delet delicios delte delver dependant dependen depenent depresion descrie desert
  desig desin desing desperat desperata detal detali detil develo develope devic diagnoses diagnosi dialoge dialogu
  dictionar diferent diner directer directo diretor discission discus discusion diseuse disperate dissert divison dring
  duing durin economic edito eduction eery efect efective effet eficient electrica elemen element elemet elment email
  emalis embarras emil emils emphases employe employee employes endpoint engie engin enginer enine ensue entier entre
  enure equation eror erro esential essa essas essay essentiel estimat ether ever everyting evey evidenc evidenca
  evidenci evidenco evry example excelent exception exemple exemples exercise existenci exorcise exorcises expansive
  expresion expressin expriment faction fallowing famil familia familias familie familier familly farther favoriet
  favorit favorita favoriti favorito favoritu feature februar febuary feld fellowing fiance fied fiel fiend fiends figur
  filed financ financia finih finis finnish firs fist fonction fonctions foote forat forma formaat formt forniture
  freind frend friands friction fried friend frist froward funcion funcions function furnitur furter futur gaden garde
  garen generat generata generati generato generte genuin genuina genuino gide glute graden grah gramma grammer grap
  greeing grop grou grup gude guid guie guten hader hapen happ happe happeen happn heder heigh hight hoever holliday
  hopital hospitaal hundre hypotheses imagina imagini imagino imge immagine impassible importan importat importent
  imposible improv includ increible inde independen indexe individua individuel individul inex informaation ingrediens
  ingredient insomni insomnie insomnio instruction integer integra integraal integrat integrata integrati integrato
  inteligence inteligent interes interet interfacce internat internationaal interne internett internt introduc introduci
  investir iside isse issu isuse jewlery jornal journaal jurnal kitchin knowlege laborator langage langages language
  larn larning laug lean leaning lear learing leasure lectura lecturi lengt leran lern lessens lesson leter lette lettre
  libraires librar licens licensee limite liste listne liten literatur literatura literaturi literaturo literaturu litte
  littel loca locution macchine machin machina makin manage managemen mange manger maning marketin massage massages
  materia materiaal materiel materiil mathematic maximem maximom maximu medan medecine media mediaan medial medica
  medicin medicina medicini medicino medicinu medicul medina mediu meeting meining membre memer mening mentiin menton
  mere merg mergee messag message mesure metho method methos meting metod middel milion millin milloin millon minimalis
  minimem minimom minium minte minuet minut mision missio misson mistaka moaning mobie mobiel mobil moble modales mode
  modeles modell moden moder modul module modulis modulus moel moher mone monito mont mony mooney moring mornin
  mortgagee moth mothe moule moules move movi mullion multipl multipla multipli multiplo multiplu muscel museu narative
  narrativ narrativa narrativi narrativo natura naturel neer nether netwerk neve nither nithing noice norma normaal
  nothin notie noting numer object objectiva objectivo objet objets obvios ocasion occured oder ofen ofer offe offie
  offre ofte oline opposte optimize optio orde ordre organiza orginal origina originel othe outlie overal package
  papular paragraph paralel parallell parametar parameter parametr parametre parametrs paren paret parlament particolar
  passible passibly passord pasword patten patter payent payment pease pece perfet perfomance perio peron perso persona
  personel personil persoon perspectiva persson pervious petty phase phon phot photosyntheses physic physis pice pictura
  picturi piec piee pint plaent plane planeet plant plante plase platfom plattform pleas plese pluming pohne poin polic
  politica pollicy pompt pone pont poper poplar pople popula populer portait posible positie positiv positiva positivi
  positivo positon posses potentiel poto potto practic practica practici practico prase precess precessing prefect
  prefile preform premise premotion prent presen present preset presets presiden presint pressent prety previos prie
  primar primise principe privileg privilegi probleem problem proces produc produca produci product profesional profesor
  professionel professur profiel profil profila profili profilo profilu profissional progam programing programm progres
  projet promis promisee prononciation proporties propper propre prosent protean protec protei protin provade provede
  provide provode psycholog pubic publi quarer quarte quer quereis queres querias question quey quic quicky quiet quik
  quit quitte radnom radom rally rando ranom rason rater rathe reactor readding realisti reall realy receive recept
  recieve recipe recognizee recommandation recruter reding reeding referenc referenca referenci referenco referencu
  regalar regin regio regula reguler relace relate relevan relevat religieus religios religius rellevant relly rely
  remeber renning repet repeta reponse repor repositor repot repy requere requered request require resect resme respinse
  respon respons responsa responsable response responso ressource restaurat restuarant resturant resul resum retur
  revenu revie rinning roading ronning runing runnin rythm saing salar sall samle sampe sampel sart savin saving savins
  scedule scedules scema scenari scenarie scenarii scenariu schedule schol schoo scree scrip secon seeping selling
  senario sentance sentence sepak separat separata separati separato seperate serer seres seret serie serieus serios
  serius serous serries serve server serves servic service servici servie servies sesion sessio sever severa severs
  shado shema shool shor shortt shot shoul sice sigle sill similor simpel simular sine singe singel singl smal socia
  sociaal socks softwaru solation solations solution sometime sorce sort sory souce spacial spalling sparate specia
  speciaal speciel spek speling spilling staart standaard standar star starrt stat statin statistic staton stil sting
  stings stock stong stor stoy straggle strat strateg straught streight strengt stres stricture strig strigs string
  strog stron strongs stroy structura structuri student succes succuss sucess suction summar summarise summery suppose
  suprise surpris surve sving symptom systeem tabe tabel tabes tabl table taes taget tale tales tank tanks targe targett
  tasting taxe teacher teaches teir televisio televisioon temperatur temperatura temperaturi temperaturo temperaturu
  templat tenat tennant tere tesis testin teucher textur textura thak than thank thans thee thei theis theiss ther
  therefor theri thess thier thig thik thin thir though three through ting tink toch togue tomat tomates tomto tonge
  tough towar traditionel trafic transparant trave traveling travell traveller travelling travl travle triffic trining
  trough troule tuch udate unde undre univers universi universo unti upate util vacation vaid valable vald valdi vale
  valeu vali validat valu variabel variable varios vean vega vegetale vegna versin versio versioon vide vido viedo
  villae villige virant visul vitamin vocabular vocation vocations volum wadding warking weeknd weid weigh weir wellcome
  werd werking wether whil whither wich widow wierd wight wile wird wirte wite witing witten wohle wold wole wome wonde
  wonderfull wong word worl woud wratten writ wudding younge
`;
