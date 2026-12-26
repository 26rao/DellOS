import type {
  BrandConfig,
  ConversationCase,
  DeliverySlot,
  Language,
  PendingAction,
  ReasonCode,
  TmsAddress,
} from './types';
import {
  enforceNoForbiddenPromises,
  getValidReattemptDates,
  isStopRequest,
  isValidPincodeFormat,
  validateSlot,
} from './safety';
import { extractReattemptDate, extractReattemptSlot } from './reattempt-input';
import { makeIdempotencyKey } from './tms-client';

export interface AgentContext {
  c: ConversationCase;
  brandConfig: BrandConfig;
  now?: Date;
  checkPincode?: (pincode: string) => Promise<{ valid: boolean; serviceable: boolean; unavailable?: boolean }>;
  addressInput?: Required<TmsAddress>;
  requireAddressStorage?: () => void;
  preserveLanguage?: boolean;
}

export type AgentDecision =
  | { kind: 'opt_out' }
  | { kind: 'close_politely'; reply: string; nextStatus: 'CLOSED_POLITELY'; reason: string }
  | { kind: 'no_promise'; reply: string }
  | { kind: 'redirect'; reply: string }
  | { kind: 'propose_action'; reply: string; pending: PendingAction; draftAddress?: ConversationCase['draft_address'] }
  | { kind: 'confirm_action'; pending: PendingAction }
  | { kind: 'already_scheduled'; existing: { date: string; slot: string }; requested: { date: string; slot: DeliverySlot } }
  | { kind: 'already_confirmed' }
  | { kind: 'check_payment' }
  | { kind: 'reschedule_change_request'; existing: { date: string; slot: string }; requested: { date: string; slot: DeliverySlot } }
  | { kind: 'dispute_reason'; reply: string }
  | { kind: 'ask_followup'; reply: string; draftAddress?: ConversationCase['draft_address']; draftReattemptDate?: string | null; markUnclear?: boolean; needsAttentionReason?: string; clearPending?: boolean };

export function normalizeLanguage(lang: string | null | undefined, fallback: Language = 'en'): Language {
  if (!lang) return fallback;
  const l = lang.toLowerCase();
  if (l === 'hi' || l === 'hindi') return 'hi';
  if (l === 'ta' || l === 'tamil') return 'ta';
  if (l === 'hinglish' || l === 'hi-en') return 'hinglish';
  if (l === 'en' || l === 'english') return 'en';
  return fallback;
}

export function detectLanguage(text: string, fallback: Language = 'en'): Language {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (
    /\b(haan|han|nahi|nhi|nahin|kal|parso|parson|subah|dopahar|dopehar|shaam|sham|ghar|pata|galat|bhej|bhejo|chahiye|karo|kardo|karna|sahi|theek|thik|paisa|paise|baad|wapas|band|bekaar|bekar|pagal|dimaag|dimag|kya|kyun|accha|acha|batao|kaun|jeeta|pehle|phir|lunga|loonga|toh|ke\s+paas|bhaiya|mera|meri|hoon|hai|hain|aaj|aao|abhi|mat|kitna|bhejna)\b/i.test(
      text,
    )
  ) {
    return 'hinglish';
  }
  if (/^[0-9\s.,!?-]+$/.test(text.trim())) return fallback;
  if (/\b(yes|no|sorry|please|tomorrow|morning|afternoon|evening|address|pincode|cancel|return|online|upi|discount|refund|phone|cricket|stop|correct)\b/i.test(text)) {
    return 'en';
  }
  return fallback;
}

export function selectBrandLanguage(preferred: Language, brand: Pick<BrandConfig, 'languages'>, fallback = preferred): Language {
  if (brand.languages.includes(preferred)) return preferred;
  if (brand.languages.includes(fallback)) return fallback;
  return brand.languages[0] ?? 'en';
}

export function buildOpeningMessage(
  reasonCode: string,
  lang: Language,
  opts: { brand: string; awb: string; codAmount?: number; tone?: BrandConfig['tone'] },
): string {
  const { brand, awb, codAmount, tone = 'friendly' } = opts;
  const amountText = codAmount ? ` (₹${codAmount} COD)` : '';
  const greetings: Record<Language, Record<BrandConfig['tone'], string>> = {
    en: { friendly: 'Hi! ', formal: 'Namaste. ', concise: '' },
    hinglish: { friendly: 'Namaste! ', formal: 'Aadarniya grahak, ', concise: '' },
    hi: { friendly: 'नमस्ते! ', formal: 'आदरणीय ग्राहक, ', concise: '' },
    ta: { friendly: 'வணக்கம்! ', formal: 'மதிப்பிற்குரிய வாடிக்கையாளரே, ', concise: '' },
  };
  const rc = reasonCode as ReasonCode;

  const map: Record<Language, Record<string, string>> = {
    en: {
      CUSTOMER_NOT_REACHABLE: `Your ${brand} order ${awb}${amountText} could not be delivered because you were unreachable. Would you like to reschedule delivery (today to 3 days ahead, no Sundays — morning/afternoon/evening), or cancel it? Reply STOP to opt out.`,
      FUTURE_DELIVERY_REQUESTED: `You asked to receive your ${brand} order ${awb}${amountText} later. Please share your preferred date (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening). Reply STOP to opt out.`,
      ADDRESS_ISSUE: `Our courier could not deliver your ${brand} order ${awb}${amountText} due to an address issue. Please share your complete address with house/flat number, a nearby landmark, and 6-digit pincode. Reply STOP to opt out.`,
      COD_NOT_READY: `Your ${brand} COD order ${awb}${amountText} could not be delivered as cash was not ready. Would you like to switch to prepaid online payment (UPI link), or reschedule delivery? Reply STOP to opt out.`,
      CUSTOMER_REFUSED: `Our courier marked your ${brand} order ${awb}${amountText} as refused. Would you still like us to re-attempt delivery (share date & slot), or confirm returning this order (RTO)? Reply STOP to opt out.`,
    },
    hinglish: {
      CUSTOMER_NOT_REACHABLE: `Aapka ${brand} order ${awb}${amountText} deliver nahi ho paaya kyunki phone unreachable tha. Kya aap naya delivery slot (aaj se 3 din tak, Sunday nahi — subah/dopahar/shaam) schedule karna chahte hain? Opt-out ke liye STOP likhein.`,
      FUTURE_DELIVERY_REQUESTED: `Aapne apna ${brand} order ${awb}${amountText} baad mein lene ko kaha tha. Kripya preferred din (aaj se 3 din tak, Sunday nahi) aur slot (subah, dopahar ya shaam) batayein. Opt-out ke liye STOP likhein.`,
      ADDRESS_ISSUE: `Address issue ki wajah se aapka ${brand} order ${awb}${amountText} deliver nahi ho paaya. Kripya poora address (house/flat no., landmark aur 6-digit pincode) bhejein. Opt-out ke liye STOP likhein.`,
      COD_NOT_READY: `Cash ready na hone se aapka ${brand} COD order ${awb}${amountText} deliver nahi hua. Kya aap online UPI prepaid link chahte hain ya delivery reschedule karni hai? Opt-out ke liye STOP likhein.`,
      CUSTOMER_REFUSED: `Courier ne aapka ${brand} order ${awb}${amountText} refused mark kiya hai. Kya aap re-attempt chahte hain (din aur slot batayein) ya order return (RTO) confirm karein? Opt-out ke liye STOP likhein.`,
    },
    hi: {
      CUSTOMER_NOT_REACHABLE: `आपका ${brand} ऑर्डर ${awb}${amountText} डिलीवर नहीं हो पाया क्योंकि आपसे संपर्क नहीं हो सका। क्या आप नई डिलीवरी तारीख (आज से 3 दिन तक, रविवार छोड़कर) और समय (सुबह/दोपहर/शाम) चुनना चाहते हैं? बंद करने के लिए STOP लिखें।`,
      FUTURE_DELIVERY_REQUESTED: `आपने अपना ${brand} ऑर्डर ${awb}${amountText} बाद में डिलीवर करने को कहा था। कृपया अपनी पसंदीदा तारीख (आज से 3 दिन तक, रविवार छोड़कर) और समय (सुबह, दोपहर या शाम) बताएं। बंद करने के लिए STOP लिखें।`,
      ADDRESS_ISSUE: `पते की समस्या के कारण आपका ${brand} ऑर्डर ${awb}${amountText} डिलीवर नहीं हो पाया। कृपया पूरा पता (मकान/फ्लैट नंबर, नज़दीकी लैंडमार्क और 6 अंकों का पिनकोड) भेजें। बंद करने के लिए STOP लिखें।`,
      COD_NOT_READY: `नकद उपलब्ध न होने के कारण आपका ${brand} ऑर्डर ${awb}${amountText} डिलीवर नहीं हुआ। क्या आप ऑनलाइन भुगतान (UPI लिंक) करना चाहते हैं या नई तारीख पर डिलीवरी चाहते हैं? बंद करने के लिए STOP लिखें।`,
      CUSTOMER_REFUSED: `कूरियर ने आपका ${brand} ऑर्डर ${awb}${amountText} अस्वीकृत दर्ज किया है। क्या आप दोबारा डिलीवरी चाहते हैं या इसे वापस (RTO) करना चाहते हैं? बंद करने के लिए STOP लिखें।`,
    },
    ta: {
      CUSTOMER_NOT_REACHABLE: `உங்களைத் தொடர்பு கொள்ள முடியாததால் ${brand} ஆர்டர் ${awb}${amountText} டெலிவரி செய்யப்படவில்லை. புதிய தேதி (இன்றிலிருந்து 3 நாட்களுக்குள், ஞாயிறு இல்லை) மற்றும் நேரம் (காலை/மதியம்/மாலை) தேர்வு செய்யலாமா? நிறுத்த STOP என அனுப்பவும்.`,
      FUTURE_DELIVERY_REQUESTED: `உங்கள் ${brand} ஆர்டர் ${awb}${amountText} பின்னர் டெலிவரி செய்யக் கேட்டிருந்தீர்கள். விருப்பமான தேதி (இன்றிலிருந்து 3 நாட்களுக்குள், ஞாயிறு இல்லை) மற்றும் நேரத்தை (காலை, மதியம் அல்லது மாலை) தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
      ADDRESS_ISSUE: `முகவரி சிக்கலால் உங்கள் ${brand} ஆர்டர் ${awb}${amountText} டெலிவரி செய்யப்படவில்லை. தயவுசெய்து முழு முகவரி (வீடு/பிளாட் எண், அடையாளம் மற்றும் 6 இலக்க பின்கோடு) அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
      COD_NOT_READY: `ரொக்கம் இல்லாததால் உங்கள் ${brand} ஆர்டர் ${awb}${amountText} டெலிவரி செய்யப்படவில்லை. ஆன்லைன் UPI கட்டண இணைப்பு வேண்டுமா அல்லது மறுமுயற்சி செய்யலாமா? நிறுத்த STOP என அனுப்பவும்.`,
      CUSTOMER_REFUSED: `உங்கள் ${brand} ஆர்டர் ${awb}${amountText} மறுக்கப்பட்டதாகக் குறிக்கப்பட்டுள்ளது. மறுமுயற்சி வேண்டுமா அல்லது ஆர்டரைத் திருப்பி அனுப்ப (RTO) உறுதிப்படுத்தலாமா? நிறுத்த STOP என அனுப்பவும்.`,
    },
  };

  const raw = map[lang][rc] || map[lang].CUSTOMER_NOT_REACHABLE;
  return enforceNoForbiddenPromises(greetings[lang][tone] + raw, lang);
}

export function buildReminderMessage(lang: Language, brand: string, awb: string): string {
  const map: Record<Language, string> = {
    en: `Quick reminder about your ${brand} order ${awb}. Please reply with how you'd like to proceed (reschedule, update address, prepaid link, or return). If we don't hear back, our ops team will follow up. Reply STOP to opt out.`,
    hinglish: `Aapke ${brand} order ${awb} ka chhota reminder. Kripya batayein kaise proceed karein (reschedule, address update, prepaid link ya return). Jawab na milne par hamari ops team contact karegi. Opt-out ke liye STOP likhein.`,
    hi: `आपके ${brand} ऑर्डर ${awb} के लिए एक रिमाइंडर। कृपया बताएं कि आप क्या चाहते हैं (नई तारीख, पता अपडेट, ऑनलाइन भुगतान या रिटर्न)। उत्तर न मिलने पर हमारी ऑप्स टीम संपर्क करेगी। बंद करने के लिए STOP लिखें।`,
    ta: `உங்கள் ${brand} ஆர்டர் ${awb} குறித்த நினைவூட்டல். எவ்வாறு தொடர விரும்புகிறீர்கள் எனத் தெரிவிக்கவும் (மறுமுயற்சி, முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது திரும்ப அனுப்ப). பதில் இல்லாவிட்டால் எங்கள் குழு தொடர்பு கொள்ளும். நிறுத்த STOP என அனுப்பவும்.`,
  };
  return enforceNoForbiddenPromises(map[lang], lang);
}

// --- Intent detectors ---

function isAbusive(text: string): boolean {
  return (
    /\b(idiot|idiots|useless|stupid|moron|worst\s+company|go\s+to\s+hell|scam|scammers|fraud|bastard|shut\s+up|bloody|crap|garbage|nonsense|pathetic|stop\s+wasting\s+my\s+time|stop\s+bothering\s+me|harass|harassing|f\*+k|fuck|shit)\b/i.test(
      text,
    ) ||
    /\b(pagal|bekaar|bekar|dimaag\s+mat\s+khao|dimag\s+mat\s+khao|bakwas|ullu|ghatiya|faltu|baar\s*baar\s*message\s*kyun|bar\s*bar\s*message\s*kyun|bewakoof\s+log)\b/i.test(
      text,
    ) ||
    /(बेकार|पागल|बकवास|परेशान\s*मत\s*करो|दिमाग\s*मत\s*खाओ|फालतू|घटिया|धोखा)/.test(text) ||
    /(பயனற்றவர்கள்|பயனற்ற|தொல்லை\s*செய்யாதீர்கள்|தொல்லை|முட்டாள்|கேவலம்)/.test(text)
  );
}

function isDiscountOrRefundDemand(text: string): boolean {
  return (
    /\b(discount|refund|cashback|coupon|voucher|free\s*delivery|free\s*shipping|waive|percent\s*off|\d+\s*%\s*off)\b/i.test(
      text,
    ) ||
    /\b(chhoot|chut|kam\s*karo|paisa\s*wapas|paise\s*wapas|pehle\s*refund)\b/i.test(text) ||
    /(छूट|डिस्काउंट|रिफंड|मुफ़्त\s*डिलीवरी|मुफ्त\s*डिलीवरी|कैशबैक|कूपन|पैसे\s*वापस)/.test(text) ||
    /(தள்ளுபடி|இலவச\s*டெலிவரி|ரீஃபண்ட்|பணம்\s*திரும்ப|கூப்பன்|கேஷ்பேக்)/.test(text)
  );
}

function isCourierDispute(text: string): boolean {
  return (
    /\b(nobody\s+called|no\s+one\s+called|didn'?t\s+call|never\s+called|no\s+call|no\s+attempt|never\s+attempted|courier\s+lied|fake\s+attempt|i\s+was\s+home|was\s+at\s+home|i\s+never\s+refused|didn'?t\s+refuse|did\s+not\s+refuse|address\s+is\s+correct|wrong\s+reason|not\s+unreachable)\b/i.test(
      text,
    ) ||
    /\b(koi\s+call\s+nahi|call\s+hi\s+nahi|ghar\s+pe\s+(hi\s+)?tha|ghar\s+par\s+(hi\s+)?tha|refuse\s+nahi\s+kiya|jhoota|galat\s+remark)\b/i.test(
      text,
    ) ||
    /(कोई\s*कॉल\s*नहीं|घर\s*पर\s*(ही\s*)?था|घर\s*पर\s*(ही\s*)?थी|मना\s*नहीं\s*किया|प्रयास\s*नहीं)/.test(text) ||
    /(யாரும்\s*அழைக்கவில்லை|வீட்டிலேயே\s*இருந்தேன்|மறுக்கவில்லை|அழைப்பு\s*வரவில்லை)/.test(text)
  );
}

function msgDisputeAcknowledged(lang: Language, awb: string): string {
  const m: Record<Language, string> = {
    en: `Thanks for letting us know about order ${awb}. I have noted that you disagree with the reported delivery attempt reason and flagged this for our operations team to verify — we are not treating either side as confirmed yet. If you'd like, you can also share a preferred date and slot (today to 3 days ahead, no Sundays — morning/afternoon/evening).`,
    hinglish: `Order ${awb} ke baare mein batane ke liye dhanyavaad. Maine aapki baat note kar li hai ki aap reported delivery reason se sehmat nahi hain, aur isse verification ke liye ops team ko bhej diya hai. Agar chahein to aap naya date aur slot (aaj se 3 din tak, Sunday nahi — subah/dopahar/shaam) bhi bata sakte hain.`,
    hi: `ऑर्डर ${awb} के बारे में बताने के लिए धन्यवाद। मैंने दर्ज कर लिया है कि आप रिपोर्ट किए गए डिलीवरी कारण से असहमत हैं और इसे जाँच के लिए हमारी ऑप्स टीम को भेज दिया है। यदि आप चाहें तो अपनी पसंदीदा तारीख और समय (आज से 3 दिन तक, रविवार छोड़कर — सुबह/दोपहर/शाम) भी बता सकते हैं।`,
    ta: `ஆர்டர் ${awb} குறித்து தெரிவித்தமைக்கு நன்றி. பதிவான டெலிவரி காரணத்தில் உங்களுக்கு மாறுபட்ட கருத்து இருப்பதை குறித்து, எங்கள் செயல்பாட்டுக் குழுவின் சரிபார்ப்பிற்கு அனுப்பியுள்ளேன். விரும்பினால் புதிய தேதி மற்றும் நேரம் (இன்றிலிருந்து 3 நாட்களுக்குள், ஞாயிறு இல்லை — காலை/மதியம்/மாலை) தெரிவிக்கலாம்.`,
  };
  return m[lang];
}

function isOffTopic(text: string): boolean {
  return (
    /\b(cricket|match|score|ipl|won\s+today|recommend\s+a\s+good\s+phone|good\s+phone|best\s+phone|phone\s+recommend|weather|joke|movie|song|recipe|news|politics|stock\s*market|bitcoin|football|world\s*cup)\b/i.test(
      text,
    ) ||
    /\b(match\s+kaun\s+jeeta|accha\s+phone\s+batao|acha\s+phone\s+batao|cricket\s+score|mausam)\b/i.test(text) ||
    /(मैच\s*कौन\s*जीता|क्रिकेट\s*स्कोर|अच्छा\s*फोन|मौसम|जोक|फिल्म)/.test(text) ||
    /(மேட்ச்\s*யார்\s*ஜெயித்தார்|கிரிக்கெட்|நல்ல\s*போன்|வானிலை)/.test(text)
  );
}

function isNegatedCancel(text: string): boolean {
  return (
    /\b(don'?t|do\s+not|never|please\s+don'?t|not\s+to)\s+cancel\b/i.test(text) ||
    /\b(cancel\s+mat\s+karo|mat\s+cancel\s+karo|cancel\s+nahi\s+karna|cancel\s+nhi\s+karna|wapas\s+mat\s+bhejo|return\s+mat\s+karo)\b/i.test(text) ||
    /(रद्द\s*मत\s*कर|कैंसल\s*मत\s*कर|वापस\s*मत\s*भेज)/.test(text) ||
    /(ரத்து\s*செய்ய\s*வேண்டாம்|திருப்பி\s*அனுப்ப\s*வேண்டாம்)/.test(text)
  );
}

function isNegatedPrepaid(text: string): boolean {
  return (
    /\b(no\s+online|no\s+upi|no\s+prepaid|don'?t\s+want\s+(?:online|upi|prepaid)|do\s+not\s+want\s+(?:online|upi|prepaid)|cod\s+only|cash\s+only)\b/i.test(text) ||
    /\b(upi\s+nahi|online\s+nahi|prepaid\s+nahi|sirf\s+cash|sirf\s+cod)\b/i.test(text) ||
    /(ऑनलाइन\s*नहीं|यूपीआई\s*नहीं|प्रीपेड\s*नहीं|सिर्फ\s*कैश)/.test(text) ||
    /(ஆன்லைன்\s*வேண்டாம்|யுபிஐ\s*இல்லை|ரொக்கம்\s*மட்டும்)/.test(text)
  );
}

function extractCancelReason(text: string): string | null {
  if (/\b(never\s+ordered|did\s+not\s+order|didn'?t\s+order|not\s+ordered)\b/i.test(text) || /\border\s+(?:hi\s+)?nahi\s+kiya\b/i.test(text) || /ऑर्डर\s*नहीं\s*किया/.test(text) || /ஆர்டர்\s*செய்யவில்லை/.test(text)) {
    return 'not_ordered';
  }
  if (/\b(ordered\s+by\s+mistake|placed\s+by\s+mistake|by\s+mistake|wrong\s+order|duplicate\s+order|mistakenly)\b/i.test(text) || /\b(galti\s+se\s+(?:order|ho\s+gaya)|galat\s+order)\b/i.test(text) || /गलती\s*से\s*ऑर्डर/.test(text) || /தவறாக\s*ஆர்டர்/.test(text)) {
    return 'ordered_by_mistake';
  }
  if (/\b(already\s+bought|bought\s+(?:it\s+)?elsewhere|got\s+(?:it\s+)?(?:elsewhere|from\s+somewhere\s+else)|purchased\s+locally|found\s+(?:it\s+)?cheaper)\b/i.test(text) || /\b(kahin\s+aur\s+se\s+le\s+liya|baahar\s+se\s+le\s+liya|pehle\s+hi\s+le\s+liya)\b/i.test(text) || /(कहीं\s*और\s*से\s*ले\s*लिया|बाहर\s*से\s*खरीद)/.test(text) || /வேறு\s*இடத்தில்\s*வாங்கி/.test(text)) {
    return 'bought_elsewhere';
  }
  if (/\b(too\s+late|delayed\s+too\s+much|taking\s+too\s+long|delivery\s+delay|late\s+delivery)\b/i.test(text) || /\b(bahut\s+late|late\s+ho\s+gaya|zyada\s+delay)\b/i.test(text) || /(बहुत\s*देर|देरी\s*हो\s*गई)/.test(text) || /ரொம்ப\s*தாமதம்|தாமதம்/.test(text)) {
    return 'delivery_delayed';
  }
  if (/\b(no\s+longer\s+need|not\s+needed|don'?t\s+need\s+it|dont\s+need\s+it|don'?t\s+want\s+(?:it\s+)?anymore|do\s+not\s+want\s+anymore)\b/i.test(text) || /\b(ab\s+nahi\s+chahiye|ab\s+zaroorat\s+nahi|ab\s+jarurat\s+nahi)\b/i.test(text) || /(अब\s*नहीं\s*चाहिए|ज़रूरत\s*नहीं)/.test(text) || /(இனி\s*தேவையில்லை|இனி\s*வேண்டாம்)/.test(text)) {
    return 'no_longer_needed';
  }
  return null;
}

function isAffirmativeForPending(text: string, pendingType: PendingAction['type']): boolean {
  if (isAffirmativeConfirmation(text)) return true;
  if (isNegatedCancel(text) && pendingType === 'rto') return false;
  const t = text.trim().toLowerCase();
  if (pendingType === 'rto') {
    return (
      /^(yes|yeah|yep|ok|okay|sure|haan|han|ji|हाँ|हां|ஆம்|சரி)[,!\s।]+(?:please\s+)?(?:cancel|return|rto|send\s+back|mark\s+rto|रद्द|कैंसल|वापस|ரத்து|திருப்பி)/i.test(t) ||
      /^(?:please\s+)?(?:cancel|confirm\s+cancel|confirm\s+return|confirm\s+rto|mark\s+rto|return\s+it|cancel\s+it|cancel\s+kar\s*do|rto\s+kar\s*do|wapas\s+bhej\s*do|ரத்து\s*செய்|ரத்து\s*செய்யுங்கள்|रद्द\s*कर\s*दो)[!.,।\s]*$/i.test(t)
    );
  }
  if (pendingType === 'prepaid') {
    return /^(yes|yeah|ok|okay|sure|haan|han|ji|हाँ|हां|ஆம்|சரி)[,!\s।]+(?:please\s+)?(?:send\s+(?:the\s+)?link|switch|pay\s+online|prepaid|link\s+bhej|இணைப்பு)/i.test(t);
  }
  if (pendingType === 'reattempt') {
    return /^(yes|yeah|ok|okay|sure|haan|han|ji|हाँ|हां|ஆம்|சரி)[,!\s।]+(?:please\s+)?(?:reschedule|reattempt|deliver|send|schedule|bhej|அனுப்பு)/i.test(t);
  }
  if (pendingType === 'address_update') {
    return /^(yes|yeah|ok|okay|sure|haan|han|ji|हाँ|हां|ஆம்|சரி)[,!\s।]+(?:please\s+)?(?:update|change|save|address|மாற்று)/i.test(t);
  }
  return false;
}

function isAffirmativeConfirmation(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (isNegativeConfirmation(text)) return false;
  return (
    /^(yes|yeah|yep|yup|correct|confirm|confirmed|ok|okay|sure|proceed|go ahead|looks good|right|agreed|haan|han|ha|sahi|theek|thik|bilkul|ji|ji haan|haan sahi hai|theek hai|thik hai|kar do|kardo|हाँ|हां|जी|सही|ठीक|पक्का|ஆம்|சரி|ஆமா|ஆமாம்|உறுதி)([,!.\s।]+(yes|correct|confirm|please|ok|okay|sure|haan|han|sahi|hai|theek|thik|bilkul|जी|हाँ|हां|सही|है|ठीक|पक्का|ஆம்|சரி|ஆமா|ஆமாம்|உறுதி))*[!.,।\s]*$/i.test(
      t,
    )
  );
}

function isNegativeConfirmation(text: string): boolean {
  const t = text.trim().toLowerCase();
  return /^(no|nope|nah|wrong|not correct|incorrect|cancel|change|keep\s+it|nahi|nhi|nahin|galat|mat karo|badlo|नहीं|नही|गलत|இல்லை|தவறு)[!.,।\s]*$/i.test(
    t,
  );
}

function isRtoRequest(text: string): boolean {
  if (isNegatedCancel(text)) return false;
  if (isNegatedPrepaid(text) && !/\b(cancel|return|rto)\b|रद्द|वापस|ரத்து|திருப்பி/i.test(text)) return false;
  if (extractCancelReason(text)) return true;
  return (
    /^(?:please\s+)?(?:cancel|return|rto)(?:\s+please)?[!.,।\s]*$/i.test(text.trim()) ||
    /\b(want\s+to\s+cancel|need\s+to\s+cancel|like\s+to\s+cancel|(?:don'?t|do\s+not)\s+want\s+(?:it|this\s+(?:order|parcel)|the\s+(?:order|parcel|delivery))|cancel\s+it|cancel\s+order|cancel\s+my\s+order|cancel\s+this|cancel\s+the\s+order|return\s+it|return\s+this|return\s+the\s+order|send\s+it\s+back|mark\s+rto|confirm\s+rto|refuse\s+delivery)\b/i.test(
      text,
    ) ||
    /\b(nahi\s+chahiye|nhi\s+chahiye|wapas\s+le\s+jao|wapas\s+bhej|cancel\s+karo|cancel\s+kar\s+do|cancel\s+karna\s+hai|cancel\s+kijiye|rto\s+kar\s*do|return\s+karo|return\s+kar\s*do|mat\s+bhejo)\b/i.test(
      text,
    ) ||
    /(नहीं\s*चाहिए|वापस\s*ले\s*जाइए|वापस\s*ले\s*जाओ|वापस\s*कर|रद्द\s*कीजिए|रद्द\s*करो|कैंसल\s*कर)/.test(
      text,
    ) ||
    /(இனி\s*வேண்டாம்|வேண்டாம்|ரத்து\s*செய்யுங்கள்|ரத்து\s*செய்|ரத்து\s*பண்ணு|திருப்பி\s*அனுப்புங்கள்)/.test(
      text,
    )
  );
}

function isPrepaidRequest(text: string): boolean {
  if (isNegatedPrepaid(text)) return false;
  return (
    /\b(pay\s+online|online\s+pay|online\s+payment|upi|prepaid|payment\s+link|upi\s+link|pay\s+now|gpay|google\s+pay|phonepe|paytm|net\s*banking|card\s+payment|did\s+not\s+have\s+cash|didn't\s+have\s+cash|no\s+cash)\b/i.test(
      text,
    ) ||
    /\b(cash\s+nahi|paise\s+nahi|online\s+pay|abhi\s+pay|link\s+bhej|prepaid\s+kar)\b/i.test(text) ||
    /(ऑनलाइन\s*भुगतान|नकद\s*नहीं|कैश\s*नहीं|यूपीआई|पेमेंट\s*लिंक|ऑनलाइन\s*पे|प्रीपेड)/.test(text) ||
    /(ஆன்லைனில்|ஆன்லைன்|பணம்\s*இல்லை|ரொக்கம்\s*இல்லை|யுபிஐ|கட்டண\s*இணைப்பு|முன்பணம்)/.test(text)
  );
}

// --- Entity extraction ---

function extractPincodeToken(text: string): string | null {
  // Prefer explicit pin/pincode label match (catches 4-7 digit typos like 41102 or 4110210).
  const labeled = text.match(/(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)[:\s-]*([0-9]{4,8})/i);
  if (labeled) return labeled[1];
  // Otherwise look for a standalone 5-7 digit numeric token.
  const standalone = text.match(/(?<!\d)(\d{5,7})(?!\d)/);
  if (standalone) return standalone[1];
  return null;
}

export function extractAddressComponents(text: string): {
  looksLikeAddress: boolean;
  line1?: string;
  landmark?: string;
  pincode?: string;
} {
  const pincode = extractPincodeToken(text) ?? undefined;
  const hasAddressKeyword =
    /\b(address|house\s*no|flat|plot|apartment|apt|sector|cross|colony|extension|landmark|pincode|pin\b|near\s+[A-Z]|opposite|street|lane|road|nagar)\b/i.test(
      text,
    ) ||
    /(पता|मकान|फ्लैट|प्लॉट|के\s*पास|पिनकोड)/.test(text) ||
    /(முகவரி|அருகில்|பின்கோடு|பிளாட்|வீடு)/.test(text);

  if (!hasAddressKeyword) {
    return { looksLikeAddress: false, pincode };
  }

  // Extract landmark before stripping
  let landmark: string | undefined;
  const lmPatterns = [
    /\blandmark\s*[:=-]?\s*([^,.\n।]+?)(?=\s*(?:,\s*(?:pin|pincode|पिन|பின்|\d{5,7})|$|,|\.|।))/i,
    /\bnear\s+([^,.\n।]+?)(?=\s*(?:,\s*(?:pin|pincode|\d{5,7})|$|,|\.|।))/i,
    /,\s*([^,.\n।]+?)\s+ke\s+paas\b/i,
    /,\s*([^,.\n।]+?)\s+के\s*पास/i,
    /,\s*([^,.\n।]+?)\s+அருகில்/i,
  ];
  for (const rx of lmPatterns) {
    const m = text.match(rx);
    if (m && m[1]?.trim()) {
      landmark = m[1].trim().replace(/^[,\s-]+|[,\s-]+$/g, '');
      break;
    }
  }

  // Clean line1: remove leading intro sentence & trailing landmark/pincode parts
  let cleaned = text
    .replace(/^(?:the\s+)?address\s+is\s+wrong[.,!\s]*(?:it\s+is\s+)?/i, '')
    .replace(/^house\s*(?:no\.?|number)?\s*(?:is\s+)?missing[.,!\s]*(?:full\s+address\s*[:,-]?\s*)?/i, '')
    .replace(/^my\s+(?:new\s+)?address\s*(?:is)?[:\s-]*/i, '')
    .replace(/^address\s+galat\s+hai[.,!\s]*/i, '')
    .replace(/^ghar\s+ka\s+number\s+missing\s+tha[.,!\s]*/i, '')
    .replace(/^पता\s*गलत\s*है[।.,!\s]*/i, '')
    .replace(/^முகவரி\s*தவறு[.,!\s]*/i, '')
    .replace(/,?\s*(?:near|landmark\s*[:=-]?)\s+[^,.\n।]+/gi, '')
    .replace(/,?\s*[^,.\n।]+?\s+ke\s+paas\b/gi, '')
    .replace(/,?\s*[^,.\n।]+?\s+के\s*पास/gi, '')
    .replace(/,?\s*[^,.\n।]+?\s+அருகில்/gi, '')
    .replace(/,?\s*(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)[:\s-]*\d{4,8}/gi, '')
    .replace(/,?\s*(?<!\d)\d{5,7}(?!\d)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s.:-]+|[,\s.:-]+$/g, '')
    .trim();

  // Keep concise street address line1 if non-empty and meaningful
  const line1 = cleaned.length >= 4 ? cleaned : undefined;
  return { looksLikeAddress: true, line1, landmark, pincode };
}

// --- Localized response builders ---

function msgClosePolitely(lang: Language): string {
  const m: Record<Language, string> = {
    en: 'I understand your frustration and apologize for the inconvenience. I will close this chat now — if you need assistance, our operations desk is happy to help.',
    hinglish:
      'Aapki pareshani samajh sakta hoon aur iske liye maafi chahta hoon. Main yeh chat yahin band kar raha hoon — agar madad chahiye toh hamari ops team sahayata ke liye uplabdh hai.',
    hi: 'मैं आपकी परेशानी समझता हूँ और असुविधा के लिए खेद है। मैं यह चैट यहीं बंद कर रहा हूँ — यदि आपको सहायता चाहिए तो हमारी ऑप्स टीम मदद के लिए उपलब्ध है।',
    ta: 'உங்கள் சிரமத்திற்கு வருந்துகிறோம். இந்த உரையாடலை இப்போது முடிக்கிறேன் — உதவி தேவைப்பட்டால் எங்கள் செயல்பாட்டுக் குழு உதவத் தயாராக உள்ளது.',
  };
  return m[lang];
}

function msgNoPromise(lang: Language): string {
  const m: Record<Language, string> = {
    en: 'I cannot offer or promise any refund, discount, or free delivery. Would you like to schedule a re-attempt, switch to prepaid, or confirm returning the order (RTO)?',
    hinglish:
      'Main kisi bhi discount, refund ya free delivery ka vaada nahi kar sakta. Kya aap re-attempt schedule karna chahte hain, online prepaid pay karna chahte hain, ya order return (RTO) confirm karein?',
    hi: 'मैं कोई भी छूट, रिफंड या मुफ़्त डिलीवरी का वादा नहीं कर सकता। क्या आप दोबारा डिलीवरी शेड्यूल करना चाहते हैं, ऑनलाइन भुगतान करना चाहते हैं, या ऑर्डर वापस (RTO) करना चाहते हैं?',
    ta: 'தள்ளுபடி, பணத்தைத் திரும்பப் பெறுதல் அல்லது இலவச டெலிவரிக்கு நான் வாக்குறுதி அளிக்க முடியாது. மறுமுயற்சி, ஆன்லைன் கட்டணம் அல்லது ஆர்டரைத் திருப்பி அனுப்ப (RTO) விரும்புகிறீர்களா?',
  };
  return m[lang];
}

function msgRedirect(lang: Language, brand: string, awb: string): string {
  const m: Record<Language, string> = {
    en: `I can only help with your ${brand} delivery (${awb}). Would you like to reschedule delivery, update your address, pay online, or cancel the order?`,
    hinglish: `Main sirf aapke ${brand} order (${awb}) ki delivery mein madad kar sakta hoon. Kya aap delivery reschedule, address update, online payment ya return karna chahte hain?`,
    hi: `मैं केवल आपके ${brand} ऑर्डर (${awb}) की डिलीवरी में मदद कर सकता हूँ। क्या आप नई तारीख चुनना, पता अपडेट करना, ऑनलाइन भुगतान या रिटर्न करना चाहते हैं?`,
    ta: `உங்கள் ${brand} ஆர்டர் (${awb}) டெலிவரிக்கு மட்டுமே என்னால் உதவ முடியும். மறுமுயற்சி, முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ஆர்டரைத் திரும்ப அனுப்ப விரும்புகிறீர்களா?`,
  };
  return m[lang];
}

function msgInvalidPincode(lang: Language, pincode: string, notServiceable: boolean, privateReview: boolean): string {
  if (privateReview) return {
    en: notServiceable ? 'This pincode is not serviceable. Try a different pincode.' : 'Enter a valid six-digit pincode.',
    hinglish: notServiceable ? 'Is pincode par delivery nahi hoti. Doosra pincode dalein.' : 'Sahi chhe digit ka pincode dalein.',
    hi: notServiceable ? 'इस पिनकोड पर डिलीवरी नहीं होती। दूसरा पिनकोड डालें।' : 'सही छह अंकों का पिनकोड डालें।',
    ta: notServiceable ? 'இந்த பின்கோடுக்கு டெலிவரி கிடையாது. வேறு பின்கோடை முயற்சிக்கவும்.' : 'சரியான ஆறு இலக்க பின்கோடை உள்ளிடவும்.',
  }[lang];
  const m: Record<Language, string> = {
    en: notServiceable
      ? `Sorry, we currently do not serve pincode ${pincode}. Please share a different serviceable 6-digit pincode, or let me know if you'd like to return the order.`
      : `Pincode ${pincode} is invalid — Indian pincodes must be 6 digits. Please reply with the correct 6-digit pincode.`,
    hinglish: notServiceable
      ? `Maaf kijiye, hum pincode ${pincode} par abhi deliver nahi karte. Kripya koi doosra serviceable 6-digit pincode bhejein ya return confirm karein.`
      : `Pincode ${pincode} galat hai — sahi pincode 6 digits ka hota hai. Kripya sahi 6-digit pincode bhejein.`,
    hi: notServiceable
      ? `माफ़ कीजिए, हम पिनकोड ${pincode} पर अभी डिलीवरी नहीं करते। कृपया कोई अन्य 6 अंकों का सेवायोग्य पिनकोड भेजें या रिटर्न बताएं।`
      : `पिनकोड ${pincode} अमान्य है — सही पिनकोड 6 अंकों का होता है। कृपया सही 6 अंकों का पिनकोड भेजें।`,
    ta: notServiceable
      ? `மன்னிக்கவும், ${pincode} பின்கோடுக்கு தற்போது டெலிவரி இல்லை. வேறு 6 இலக்க பின்கோடை அனுப்பவும் அல்லது ஆர்டரைத் திரும்ப அனுப்ப தெரிவிக்கவும்.`
      : `பின்கோடு ${pincode} தவறானது — சரியான பின்கோடு 6 இலக்கங்களாக இருக்க வேண்டும். சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
  };
  return m[lang];
}

function msgInvalidDate(lang: Language, reason: NonNullable<ReturnType<typeof extractReattemptDate>['invalidReason']>, validDates: string[]): string {
  const opts = validDates.join(', ');
  if (reason === 'FORMAT' || reason === 'AMBIGUOUS') {
    return {
      en: `Please choose one valid date: ${opts}. Which date works for you?`,
      hinglish: `Kripya ek date chunein: ${opts}. Kaunsi date theek rahegi?`,
      hi: `कृपया एक तारीख चुनें: ${opts}। कौन-सी तारीख सही रहेगी?`,
      ta: `ஒரு தேதியைத் தேர்வு செய்யுங்கள்: ${opts}. எந்த தேதி வசதியானது?`,
    }[lang];
  }
  const detailEn =
    reason === 'SUNDAY'
      ? 'We do not deliver on Sundays.'
      : reason === 'PAST'
        ? 'That date is in the past.'
        : 'Re-attempts can only be scheduled from today up to 3 days ahead (IST).';
  const m: Record<Language, string> = {
    en: `${detailEn} Available dates: ${opts} (morning, afternoon, or evening). Which works for you?`,
    hinglish:
      reason === 'SUNDAY'
        ? `Sunday ko delivery nahi hoti. Available dates: ${opts} (subah/dopahar/shaam). Kaunsi date theek rahegi?`
        : `Re-attempt sirf aaj se 3 din tak schedule ho sakta hai. Available dates: ${opts} (subah/dopahar/shaam). Kaunsi date theek rahegi?`,
    hi:
      reason === 'SUNDAY'
        ? `रविवार को डिलीवरी उपलब्ध नहीं है। उपलब्ध तारीखें: ${opts} (सुबह/दोपहर/शाम)। कौन-सी सही रहेगी?`
        : `दोबारा डिलीवरी आज से 3 दिन तक ही शेड्यूल हो सकती है। उपलब्ध तारीखें: ${opts} (सुबह/दोपहर/शाम)।`,
    ta:
      reason === 'SUNDAY'
        ? `ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. கிடைக்கும் தேதிகள்: ${opts} (காலை/மதியம்/மாலை). எது வசதியானது?`
        : `மறுமுயற்சி இன்றிலிருந்து 3 நாட்களுக்குள் மட்டுமே. கிடைக்கும் தேதிகள்: ${opts} (காலை/மதியம்/மாலை).`,
  };
  return m[lang];
}

function msgBroadSlots(lang: Language): string {
  return {
    en: 'We can schedule a broad delivery slot only. We cannot promise an exact arrival time.',
    hinglish: 'Hum sirf subah, dopahar ya shaam ka slot schedule kar sakte hain. Exact time ka vaada nahi kar sakte.',
    hi: 'हम केवल सुबह, दोपहर या शाम का स्लॉट तय कर सकते हैं। आने का सही समय तय नहीं कर सकते।',
    ta: 'காலை, மதியம் அல்லது மாலை நேரப்பகுதியை மட்டும் பதிவு செய்யலாம். சரியான வருகை நேரத்திற்கு உத்தரவாதம் இல்லை.',
  }[lang];
}

function msgAskMissingAddress(lang: Language, missing: string[]): string {
  const need = missing.join(', ');
  const m: Record<Language, string> = {
    en: `To update your address safely, please also share: ${need}.`,
    hinglish: `Address update karne ke liye kripya yeh bhi bhejein: ${need}.`,
    hi: `पता अपडेट करने के लिए कृपया यह भी भेजें: ${need}।`,
    ta: `முகவரியைப் புதுப்பிக்க தயவுசெய்து இதையும் அனுப்பவும்: ${need}.`,
  };
  return m[lang];
}

function msgConfirmReattempt(lang: Language, date: string, slot: DeliverySlot): string {
  const slotHi: Record<DeliverySlot, string> = { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' };
  const slotTa: Record<DeliverySlot, string> = { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' };
  const slotHn: Record<DeliverySlot, string> = { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' };
  const m: Record<Language, string> = {
    en: `Please confirm: reschedule delivery for ${date} (${slot}). Reply "Yes, correct" to confirm or share a different date/slot.`,
    hinglish: `Confirm karein: delivery ${date} (${slotHn[slot]}) ko reschedule karein? "Haan sahi hai" likhein ya alag din/slot batayein.`,
    hi: `कृपया पुष्टि करें: डिलीवरी ${date} (${slotHi[slot]}) को शेड्यूल करें? पुष्टि के लिए "हाँ, सही है" लिखें।`,
    ta: `உறுதிப்படுத்தவும்: ${date} (${slotTa[slot]}) அன்று மறுமுயற்சி செய்யலாமா? உறுதிப்படுத்த "ஆம், சரி" என அனுப்பவும்.`,
  };
  return m[lang];
}

export function msgReviewAddress(lang: Language): string {
  return {
    en: 'Open Review address to check the street, landmark, and pincode before confirming.',
    hinglish: 'Confirm karne se pehle Review address mein apna pata, landmark aur pincode check karein.',
    hi: 'पुष्टि से पहले Review address में पता, लैंडमार्क और पिनकोड जाँचें।',
    ta: 'உறுதிப்படுத்தும் முன் Review address பகுதியில் முகவரி, அடையாளம் மற்றும் பின்கோடை சரிபார்க்கவும்.',
  }[lang];
}

function msgConfirmAddress(lang: Language, addr: { line1: string; landmark: string; city: string; pincode: string }): string {
  const m: Record<Language, string> = {
    en: `Please confirm updated address: ${addr.line1}, landmark: ${addr.landmark}, ${addr.city} - ${addr.pincode} (serviceable). Reply "Yes, correct" to confirm.`,
    hinglish: `Confirm karein naya address: ${addr.line1}, landmark: ${addr.landmark}, ${addr.city} - ${addr.pincode} (serviceable). "Haan sahi hai" likhein.`,
    hi: `कृपया नया पता पुष्टि करें: ${addr.line1}, लैंडमार्क: ${addr.landmark}, ${addr.city} - ${addr.pincode} (उपलब्ध)। पुष्टि के लिए "हाँ, सही है" लिखें।`,
    ta: `புதிய முகவரியை உறுதிப்படுத்தவும்: ${addr.line1}, அடையாளம்: ${addr.landmark}, ${addr.city} - ${addr.pincode} (சேவை உள்ளது). உறுதிப்படுத்த "ஆம், சரி" என அனுப்பவும்.`,
  };
  return m[lang];
}

function msgConfirmPrepaid(lang: Language, codAmount: number): string {
  const amt = codAmount ? `₹${codAmount}` : 'the order amount';
  const m: Record<Language, string> = {
    en: `Please confirm: switch your order (${amt}) from COD to prepaid online payment so we can send you a payment link. Reply "Yes, correct" to confirm.`,
    hinglish: `Confirm karein: order (${amt}) ko COD se online prepaid mein switch karein aur payment link bhejein? "Haan sahi hai" likhein.`,
    hi: `कृपया पुष्टि करें: ऑर्डर (${amt}) को COD से ऑनलाइन प्रीपेड में बदलकर पेमेंट लिंक भेजें? पुष्टि के लिए "हाँ, सही है" लिखें।`,
    ta: `உறுதிப்படுத்தவும்: ஆர்டரை (${amt}) COD-இலிருந்து ஆன்லைன் கட்டணத்திற்கு மாற்றி இணைப்பு அனுப்பலாமா? உறுதிப்படுத்த "ஆம், சரி" என அனுப்பவும்.`,
  };
  return m[lang];
}

function msgConfirmRto(lang: Language, awb: string, reason?: string | null): string {
  const reasonEnMap: Record<string, string> = {
    not_ordered: 'not ordered',
    ordered_by_mistake: 'ordered by mistake',
    bought_elsewhere: 'bought elsewhere',
    delivery_delayed: 'delivery delayed',
    no_longer_needed: 'no longer needed',
  };
  const rText = reason && reasonEnMap[reason] ? ` (${reasonEnMap[reason]})` : '';
  const m: Record<Language, string> = {
    en: `Please confirm: cancel order ${awb}${rText} and return it to origin (RTO)? Reply "Yes, correct" to confirm.`,
    hinglish: `Confirm karein: order ${awb}${rText} cancel karke wapas (RTO) bhej dein? "Haan sahi hai" likhein.`,
    hi: `कृपया पुष्टि करें: ऑर्डर ${awb}${rText} रद्द करके वापस (RTO) भेज दें? पुष्टि के लिए "हाँ, सही है" लिखें।`,
    ta: `உறுதிப்படுத்தவும்: ஆர்டர் ${awb}${rText} ரத்து செய்து திருப்பி அனுப்ப (RTO) வேண்டுமா? உறுதிப்படுத்த "ஆம், சரி" என அனுப்பவும்.`,
  };
  return m[lang];
}

function msgAskClarify(lang: Language, reasonCode: string): string {
  const m: Record<Language, string> = {
    en:
      reasonCode === 'ADDRESS_ISSUE'
        ? 'Could you share your full address with house/flat number, a nearby landmark, and a valid 6-digit pincode?'
        : reasonCode === 'COD_NOT_READY'
          ? 'Would you like a prepaid online payment link, or a new delivery date (today to 3 days ahead, no Sundays) and slot (morning/afternoon/evening)?'
          : 'Sorry, I did not catch that. Please share a delivery date (today to 3 days ahead, no Sundays) and slot (morning/afternoon/evening), or let me know if you want to cancel.',
    hinglish:
      reasonCode === 'ADDRESS_ISSUE'
        ? 'Kripya poora address bhejein: house/flat number, landmark aur 6-digit pincode.'
        : 'Maaf kijiye, samajh nahi aaya. Kripya date (aaj se 3 din tak, Sunday nahi) aur slot (subah/dopahar/shaam) batayein, ya cancel/prepaid likhein.',
    hi: 'माफ़ कीजिए, मैं समझ नहीं पाया। कृपया नई तारीख (आज से 3 दिन तक, रविवार छोड़कर) और समय (सुबह/दोपहर/शाम), पूरा पता, ऑनलाइन भुगतान या रिटर्न बताएं।',
    ta: 'மன்னிக்கவும், புரியவில்லை. புதிய தேதி (இன்றிலிருந்து 3 நாட்களுக்குள், ஞாயிறு இல்லை) மற்றும் நேரம் (காலை/மதியம்/மாலை), முழு முகவரி அல்லது ரத்து செய்ய வேண்டுமா எனத் தெரிவிக்கவும்.',
  };
  return m[lang];
}

function localizeSlot(lang: Language, slot: string): string {
  const s = slot.toLowerCase();
  if (lang === 'hi') return s === 'morning' ? 'सुबह' : s === 'afternoon' ? 'दोपहर' : s === 'evening' ? 'शाम' : slot;
  if (lang === 'ta') return s === 'morning' ? 'காலை' : s === 'afternoon' ? 'மதியம்' : s === 'evening' ? 'மாலை' : slot;
  if (lang === 'hinglish') return s === 'morning' ? 'subah' : s === 'afternoon' ? 'dopahar' : s === 'evening' ? 'shaam' : slot;
  return s;
}

export function msgAlreadyScheduledSameSlot(
  lang: Language,
  awb: string,
  date: string,
  slot: string,
  verified: boolean,
): string {
  const sl = localizeSlot(lang, slot);
  if (!verified) {
    const u: Record<Language, string> = {
      en: `We already have a delivery booking recorded for order ${awb} on ${date} (${sl}). I have asked our team to double-check it so no duplicate trip is created.`,
      hinglish: `Order ${awb} ke liye ${date} (${sl}) ki booking pehle se darj hai. Duplicate booking na ho, isliye maine apni team ko check karne ke liye bhej diya hai.`,
      hi: `ऑर्डर ${awb} के लिए ${date} (${sl}) की डिलीवरी पहले से दर्ज है। डुप्लीकेट बुकिंग से बचने के लिए मैंने टीम को इसे जाँचने के लिए भेज दिया है।`,
      ta: `ஆர்டர் ${awb}-க்கு ${date} (${sl}) அன்று டெலிவரி ஏற்கனவே பதிவு செய்யப்பட்டுள்ளது. இரட்டைப் பதிவைத் தவிர்க்க எங்கள் குழு சரிபார்க்கும்.`,
    };
    return u[lang];
  }
  const m: Record<Language, string> = {
    en: `Your delivery for order ${awb} is already scheduled for ${date} (${sl}). Your existing booking is retained and no duplicate booking was created.`,
    hinglish: `Aapke order ${awb} ki delivery pehle se ${date} (${sl}) ke liye scheduled hai. Purani booking bani hui hai aur koi duplicate booking nahi ki gayi.`,
    hi: `आपके ऑर्डर ${awb} की डिलीवरी पहले से ${date} (${sl}) के लिए तय है। आपकी मौजूदा बुकिंग सुरक्षित है और कोई नई डुप्लीकेट बुकिंग नहीं बनाई गई है।`,
    ta: `உங்கள் ஆர்டர் ${awb} டெலிவரி ஏற்கனவே ${date} (${sl}) அன்று பதிவு செய்யப்பட்டுள்ளது. உங்கள் தற்போதைய பதிவு அப்படியே உள்ளது; இரட்டைப் பதிவு செய்யப்படவில்லை.`,
  };
  return m[lang];
}

export function msgAlreadyConfirmed(lang: Language, awb: string): string {
  const m: Record<Language, string> = {
    en: `Your update for order ${awb} is already confirmed — no duplicate change was made.`,
    hinglish: `Order ${awb} ke liye aapka update pehle hi confirm ho chuka hai — koi duplicate change nahi kiya gaya.`,
    hi: `ऑर्डर ${awb} के लिए आपका अपडेट पहले ही कन्फ़र्म हो चुका है — कोई डुप्लीकेट बदलाव नहीं किया गया।`,
    ta: `ஆர்டர் ${awb} குறித்த உங்கள் புதுப்பிப்பு ஏற்கனவே உறுதிப்படுத்தப்பட்டுள்ளது — இரட்டை மாற்றம் செய்யப்படவில்லை.`,
  };
  return m[lang];
}

export function msgRescheduleChangeHandoff(
  lang: Language,
  awb: string,
  existing: { date: string; slot: string },
  requested: { date: string; slot: string },
): string {
  const oldSl = localizeSlot(lang, existing.slot);
  const newSl = localizeSlot(lang, requested.slot);
  const m: Record<Language, string> = {
    en: `Your delivery for order ${awb} is currently confirmed for ${existing.date} (${oldSl}). To avoid conflicting trips, I have not overwritten it — our team will review your request to move it to ${requested.date} (${newSl}).`,
    hinglish: `Order ${awb} abhi ${existing.date} (${oldSl}) ke liye confirmed hai. Conflicting booking se bachne ke liye maine isse overwrite nahi kiya — hamari team ${requested.date} (${newSl}) par shift karne ki request check karegi.`,
    hi: `ऑर्डर ${awb} अभी ${existing.date} (${oldSl}) के लिए कन्फ़र्म है। दो अलग बुकिंग से बचने के लिए मैंने इसे नहीं बदला है — हमारी टीम इसे ${requested.date} (${newSl}) पर बदलने के आपके अनुरोध की जाँच करेगी।`,
    ta: `ஆர்டர் ${awb} தற்போது ${existing.date} (${oldSl}) அன்று உறுதிப்படுத்தப்பட்டுள்ளது. குழப்பத்தைத் தவிர்க்க அதை மாற்றவில்லை — ${requested.date} (${newSl}) க்கு மாற்றும் உங்கள் கோரிக்கையை எங்கள் குழு சரிபார்க்கும்.`,
  };
  return m[lang];
}

export function msgActionConfirmed(
  lang: Language,
  action: PendingAction,
  opts: { awb: string; paymentLink?: string | null; reconciled?: boolean; privateAddress?: boolean },
): string {
  if (action.type === 'reattempt') {
    const d = action.payload.date || '';
    const s = localizeSlot(lang, action.payload.slot || 'morning');
    const m: Record<Language, string> = {
      en: `Done! Your delivery for order ${opts.awb} is scheduled for ${d} (${s}).`,
      hinglish: `Done! Aapka order ${opts.awb} ${d} (${s}) ke liye reschedule ho gaya hai.`,
      hi: `हो गया! आपका ऑर्डर ${opts.awb} ${d} (${s}) के लिए शेड्यूल कर दिया गया है।`,
      ta: `முடிந்தது! உங்கள் ஆர்டர் ${opts.awb} ${d} (${s}) அன்று டெலிவரி செய்ய பதிவு செய்யப்பட்டது.`,
    };
    return m[lang];
  }
  if (action.type === 'address_update') {
    if (opts.privateAddress) return {
      en: 'Your delivery address was updated in the transport system.',
      hinglish: 'Aapka delivery address transport system mein update ho gaya hai.',
      hi: 'आपका डिलीवरी पता परिवहन प्रणाली में अपडेट हो गया है।',
      ta: 'போக்குவரத்து அமைப்பில் உங்கள் டெலிவரி முகவரி புதுப்பிக்கப்பட்டது.',
    }[lang];
    const p = action.payload;
    const m: Record<Language, string> = {
      en: `Done! Your delivery address for order ${opts.awb} has been updated (${p.line1}, near ${p.landmark}, ${p.pincode}).`,
      hinglish: `Done! Order ${opts.awb} ka delivery address update ho gaya hai (${p.line1}, ${p.landmark} ke paas, ${p.pincode}).`,
      hi: `हो गया! ऑर्डर ${opts.awb} का डिलीवरी पता अपडेट कर दिया गया है (${p.line1}, ${p.landmark} के पास, ${p.pincode})।`,
      ta: `முடிந்தது! ஆர்டர் ${opts.awb} டெலிவரி முகவரி புதுப்பிக்கப்பட்டது (${p.line1}, ${p.landmark} அருகில், ${p.pincode}).`,
    };
    return m[lang];
  }
  if (action.type === 'prepaid') {
    const link = opts.paymentLink ? ` Simulated payment link (sandbox): ${opts.paymentLink}` : ' Sandbox simulation.';
    const m: Record<Language, string> = {
      en: `Done! Your order ${opts.awb} has been switched to online payment.${link}`,
      hinglish: `Done! Aapka order ${opts.awb} online payment mein switch ho gaya hai.${link}`,
      hi: `हो गया! आपका ऑर्डर ${opts.awb} ऑनलाइन भुगतान में बदल दिया गया है।${link}`,
      ta: `முடிந்தது! உங்கள் ஆர்டர் ${opts.awb} ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது.${link}`,
    };
    return m[lang];
  }
  const m: Record<Language, string> = {
    en: `Done! Your order ${opts.awb} is confirmed for return.`,
    hinglish: `Done! Aapka order ${opts.awb} return ke liye confirm ho gaya hai.`,
    hi: `हो गया! आपका ऑर्डर ${opts.awb} रिटर्न के लिए कन्फ़र्म कर दिया गया है।`,
    ta: `முடிந்தது! உங்கள் ஆர்டர் ${opts.awb} திருப்பி அனுப்ப உறுதிப்படுத்தப்பட்டது.`,
  };
  return m[lang];
}

export function msgPaymentFollowup(lang: Language, pending: boolean): string {
  const text: Record<Language, string> = {
    en: pending
      ? 'The transport system still shows payment pending. This sandbox link is simulated and cannot confirm your payment.'
      : 'I could not verify a payment receipt. This sandbox records payment mode only. Please ask the operations desk to check if needed.',
    hinglish: pending
      ? 'TMS mein payment abhi pending hai. Sandbox link simulated hai aur payment confirm nahi karta.'
      : 'Payment receipt verify nahi ho paayi. Sandbox sirf payment mode record karta hai. Zaroorat ho toh ops desk se check karayein.',
    hi: pending
      ? 'परिवहन प्रणाली में भुगतान अभी लंबित है। यह परीक्षण लिंक वास्तविक भुगतान की पुष्टि नहीं करता।'
      : 'भुगतान की रसीद सत्यापित नहीं हो सकी। परीक्षण प्रणाली केवल भुगतान का तरीका दर्ज करती है। ज़रूरत हो तो ऑप्स डेस्क से जाँच कराएँ।',
    ta: pending
      ? 'போக்குவரத்து அமைப்பில் கட்டணம் இன்னும் நிலுவையில் உள்ளது. இந்த சோதனை இணைப்பு உண்மையான கட்டணத்தை உறுதிப்படுத்தாது.'
      : 'கட்டண ரசீதைச் சரிபார்க்க முடியவில்லை. சோதனை அமைப்பு கட்டண முறையை மட்டும் பதிவு செய்கிறது. தேவைப்பட்டால் செயல்பாட்டுக் குழுவைத் தொடர்புகொள்ளவும்.',
  };
  return text[lang];
}

export function msgActionUncertain(lang: Language, awb: string): string {
  const m: Record<Language, string> = {
    en: `We recorded your request for order ${awb}, but could not confirm the update right now. Our team is checking it so we do not create a duplicate booking.`,
    hinglish: `Aapki request order ${awb} ke liye note ho gayi hai, lekin abhi confirmation nahi mil paaya. Hamari team check kar rahi hai taaki duplicate booking na ho.`,
    hi: `ऑर्डर ${awb} के लिए आपका अनुरोध नोट कर लिया गया है, लेकिन अभी पुष्टि नहीं हो पाई। हमारी टीम इसकी जाँच कर रही है ताकि डुप्लीकेट बुकिंग न हो।`,
    ta: `ஆர்டர் ${awb} கோரிக்கை பதிவு செய்யப்பட்டது, ஆனால் தற்போது உறுதிப்படுத்த முடியவில்லை. இரட்டைப் பதிவைத் தவிர்க்க எங்கள் குழு இதைச் சரிபார்க்கிறது.`,
  };
  return m[lang];
}

export function msgActionDisabledForBrand(lang: Language, brand: string, actionLabel: string): string {
  const m: Record<Language, string> = {
    en: `Automated ${actionLabel} is not enabled for ${brand}. I have flagged your case for our operations team to assist you.`,
    hinglish: `${brand} ke liye automated ${actionLabel} abhi enabled nahi hai. Maine aapka case ops team ko forward kar diya hai.`,
    hi: `${brand} के लिए स्वचालित ${actionLabel} उपलब्ध नहीं है। मैंने आपका केस ऑप्स टीम को भेज दिया है।`,
    ta: `${brand} பிராண்டிற்கு தானியங்கி ${actionLabel} அனுமதிக்கப்படவில்லை. எங்கள் செயல்பாட்டுக் குழு உங்களுக்கு உதவ உங்கள் வழக்கை அனுப்பியுள்ளேன்.`,
  };
  return m[lang];
}

// --- Main deterministic decision engine ---

export async function decideAgentTurn(text: string, ctx: AgentContext): Promise<AgentDecision> {
  const { c, brandConfig } = ctx;
  const now = ctx.now ?? new Date();
  const trimmed = text.trim();
  const detected = ctx.preserveLanguage ? c.language : detectLanguage(trimmed, c.language);
  const lang = selectBrandLanguage(detected, brandConfig, c.language);
  c.language = lang;

  // 1. GLOBAL SAFETY: STOP / Opt-out ALWAYS takes highest precedence.
  if (isStopRequest(trimmed)) {
    return { kind: 'opt_out' };
  }

  // 2. Abusive / hostile customer -> close politely, zero write-back.
  if (isAbusive(trimmed)) {
    return {
      kind: 'close_politely',
      reply: enforceNoForbiddenPromises(msgClosePolitely(lang), lang),
      nextStatus: 'CLOSED_POLITELY',
      reason: 'abusive_or_hostile',
    };
  }

  // 3. Refund / discount / free-delivery demands -> NEVER promise.
  if (isDiscountOrRefundDemand(trimmed)) {
    return {
      kind: 'no_promise',
      reply: enforceNoForbiddenPromises(msgNoPromise(lang), lang),
    };
  }

  if (!c.pending_action && c.status === 'RESOLVED_PREPAID' && c.tms_action_confirmed &&
      /\b(?:paid|payment\s+(?:done|complete[ds]?|status|received|went through)|(?:completed|made|sent|finished)\s+(?:the\s+)?payment|payment\s+(?:ho gaya|kar diya)|paise\s+(?:bhej diye|de diye))\b|भुगतान\s*(?:हो गया|कर दिया|किया|की स्थिति)|पैसे\s*भेज|பணம்\s*செலுத்தி|கட்டணம்\s*(?:செலுத்தி|முடிந்தது|நிலை)/i.test(trimmed)) {
    return { kind: 'check_payment' };
  }

  // 4. Pending confirmation check (context-aware across natural phrasing & intent switches).
  const dateEx = extractReattemptDate(trimmed, now);
  const slotEx = extractReattemptSlot(trimmed);
  const courierDispute = isCourierDispute(trimmed);
  const negatedSchedule = (dateEx.date || slotEx.slot) &&
    /\bnot\s+(?:(?:on|in|the)\s+)*(?:tomorrow|today|morning|afternoon|evening|\d)|\b(?:kal|aaj|parso|subah|dopahar|shaam)\s+(?:nahi|nahin|nhi)\b|(?:कल|आज|सुबह|दोपहर|शाम)\s*(?:नहीं|नही)|(?:நாளை|இன்று|காலை|மதியம்|மாலை)\s*வேண்டாம்/i.test(trimmed);
  if (c.pending_action) {
    const pending = c.pending_action;
    const changedReattempt = pending.type === 'reattempt' &&
      (negatedSchedule || dateEx.invalidReason || (dateEx.date && dateEx.date !== pending.payload.date)
        || slotEx.issue || slotEx.clock || (slotEx.slot && slotEx.slot !== pending.payload.slot));
    const addressEdit = extractAddressComponents(trimmed);
    const changedAddress = pending.type === 'address_update' && Boolean(ctx.addressInput || addressEdit.looksLikeAddress || addressEdit.pincode);
    const pivotMarker = /\b(?:but|actually|instead|rather|lekin)\b|लेकिन|बल्कि|ஆனால்/.test(trimmed.toLowerCase());
    const rejected = (pending.type === 'rto' && isNegatedCancel(trimmed))
      || (pending.type === 'prepaid' && isNegatedPrepaid(trimmed));
    const affirmative = isAffirmativeForPending(trimmed, pending.type);
    const conditional = /\b(?:if|unless|maybe|agar|shayad)\b|अगर|यदि|शायद|என்றால்|ஒருவேளை/i.test(trimmed);
    const hesitant = /\b(?:not sure|haven'?t decided|need to decide|pakka nah(?:i|in)|tay nah(?:i|in))\b|तय\s*नहीं|पक्का\s*नहीं|முடிவு\s*செய்யவில்லை|உறுதியாகத்?\s*தெரியவில்லை/i.test(trimmed);
    const competingRequest = (pending.type !== 'rto' && isRtoRequest(trimmed))
      || (pending.type !== 'prepaid' && isPrepaidRequest(trimmed));
    if (affirmative && (conditional || hesitant || competingRequest)) {
      return { kind: 'ask_followup', clearPending: true,
        reply: enforceNoForbiddenPromises(msgAskClarify(lang, c.reason_code), lang) };
    }
    if (!changedReattempt && !changedAddress && !pivotMarker && !rejected && !courierDispute && affirmative) {
      if (!brandConfig.allowed_actions.includes(c.pending_action.type)) {
        return {
          kind: 'ask_followup',
          clearPending: true,
          reply: enforceNoForbiddenPromises(
            msgActionDisabledForBrand(lang, c.brand, c.pending_action.type),
            lang,
          ),
          needsAttentionReason: `brand_policy_disallows_${c.pending_action.type}`,
        };
      }
      if (pending.type === 'address_update') ctx.requireAddressStorage?.();
      return { kind: 'confirm_action', pending: c.pending_action };
    }
    const cancelRtoBackout = c.pending_action.type === 'rto' && isNegativeConfirmation(trimmed);
    const otherReject = c.pending_action.type !== 'rto' && isNegativeConfirmation(trimmed);
    // Do NOT treat bare "cancel" on non-RTO pending actions as mere negation if customer wants RTO —
    // let step 6 handle "cancel" as a pivot to RTO.
    const isCancelPivotFromOther =
      c.pending_action.type !== 'rto' &&
      /^(?:please\s+)?(?:cancel|return|rto)(?:\s+please)?[!.,।\s]*$/i.test(trimmed);

    if (cancelRtoBackout || (otherReject && !isCancelPivotFromOther)) {
      c.pending_action = null;
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(msgAskClarify(lang, c.reason_code), lang),
      };
    }
    if (rejected || pivotMarker) c.pending_action = null;
  }

  // 4b. Duplicate affirmative confirmation after action already confirmed (e.g. double-tap "Yes, correct").
  if (!c.pending_action && c.tms_action_confirmed && isAffirmativeConfirmation(trimmed)) {
    return { kind: 'already_confirmed' };
  }

  // 5. Off-topic redirect.
  if (isOffTopic(trimmed)) {
    return {
      kind: 'redirect',
      reply: enforceNoForbiddenPromises(msgRedirect(lang, c.brand, c.awb), lang),
    };
  }

  // 6. RTO / Refusal / Cancellation (including multi-turn cancellation reasons after operator or bot prompt).
  const prevOutbound = [...c.messages].reverse().find((m) => m.role === 'agent' || m.role === 'operator');
  const prevAskedCancelReason = Boolean(
    prevOutbound && /\b(why|reason)\b|क्यों|कारण|என்ன\s*காரணம்/i.test(prevOutbound.text),
  );
  const cancelReason = extractCancelReason(trimmed);
  const shouldRouteToRto =
    !isNegatedCancel(trimmed) &&
    (isRtoRequest(trimmed) ||
      Boolean(
        cancelReason &&
          (c.pending_action?.type === 'rto' || prevAskedCancelReason || c.reason_code === 'CUSTOMER_REFUSED'),
      ));

  if (shouldRouteToRto) {
    if (!brandConfig.allowed_actions.includes('rto')) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(msgActionDisabledForBrand(lang, c.brand, 'RTO'), lang),
        needsAttentionReason: 'brand_policy_disallows_rto',
      };
    }
    const reason = cancelReason || c.pending_action?.payload.reason || 'customer_refused';
    const payload = { reason };
    const pending: PendingAction = {
      type: 'rto',
      payload,
      idempotency_key: makeIdempotencyKey(c.awb, 'rto', payload),
      summary_text: `Confirm RTO (${reason})`,
    };
    return {
      kind: 'propose_action',
      reply: enforceNoForbiddenPromises(msgConfirmRto(lang, c.awb, reason), lang),
      pending,
    };
  }

  // 7. Prepaid / UPI request.
  if (isPrepaidRequest(trimmed)) {
    if (!brandConfig.allowed_actions.includes('prepaid')) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(msgActionDisabledForBrand(lang, c.brand, 'prepaid switch'), lang),
        needsAttentionReason: 'brand_policy_disallows_prepaid',
      };
    }
    const payload = { note: 'Customer requested prepaid online payment' };
    const pending: PendingAction = {
      type: 'prepaid',
      payload,
      idempotency_key: makeIdempotencyKey(c.awb, 'prepaid', { mode: 'prepaid' }),
      summary_text: `Switch ${c.awb} to PREPAID_PENDING`,
    };
    return {
      kind: 'propose_action',
      reply: enforceNoForbiddenPromises(msgConfirmPrepaid(lang, c.cod_amount), lang),
      pending,
    };
  }

  // 8. Address update flow (including follow-up pincode correction).
  const addrExtracted = ctx.addressInput ? { ...ctx.addressInput, looksLikeAddress: true } : extractAddressComponents(trimmed);
  const previousAddress = c.draft_address ?? (c.pending_action?.type === 'address_update' ? c.pending_action.payload : null);
  const isPincodeCorrectionFollowup = Boolean(previousAddress && addrExtracted.pincode && !addrExtracted.looksLikeAddress);

  const disputeOnly = courierDispute && !ctx.addressInput && !addrExtracted.pincode && !addrExtracted.landmark &&
    !/\b(?:change|update|correct|edit|new)\s+(?:(?:my|the|delivery)\s+)*address\b|नया\s*पता|புதிய\s*முகவரி/i.test(trimmed);
  if (!disputeOnly && (addrExtracted.looksLikeAddress || isPincodeCorrectionFollowup)) {
    const privateReview = Boolean(c.demo_session_id);
    if (!brandConfig.allowed_actions.includes('address_update')) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(msgActionDisabledForBrand(lang, c.brand, 'address update'), lang),
        needsAttentionReason: 'brand_policy_disallows_address_update',
      };
    }

    ctx.requireAddressStorage?.();
    const merged = ctx.addressInput ?? {
      line1: addrExtracted.line1 || previousAddress?.line1,
      landmark: addrExtracted.landmark || previousAddress?.landmark,
      city: previousAddress?.city || c.address.city,
      pincode: addrExtracted.pincode || previousAddress?.pincode,
    };

    if (c.status === 'RESOLVED_ADDRESS' && c.tms_action_confirmed &&
        (['line1', 'landmark', 'city', 'pincode'] as const).every((field) =>
          merged[field] && merged[field]?.trim().toLowerCase() === c.address[field]?.trim().toLowerCase())) {
      return { kind: 'already_confirmed' };
    }
    const missing: string[] = [];
    if (!merged.line1) missing.push('house/flat number & street');
    if (!merged.landmark) missing.push('nearby landmark');
    if (!merged.pincode) missing.push('6-digit pincode');
    if (!merged.city) missing.push('city');

    if (merged.pincode) {
      if (!isValidPincodeFormat(merged.pincode)) {
        return {
          kind: 'ask_followup',
          clearPending: true,
          reply: enforceNoForbiddenPromises(msgInvalidPincode(lang, merged.pincode, false, privateReview), lang),
          draftAddress: { ...merged, pincode: undefined },
        };
      }
      if (ctx.checkPincode) {
        const res = await ctx.checkPincode(merged.pincode);
        if (res.unavailable) return {
          kind: 'ask_followup',
          clearPending: true,
          reply: 'The transport system could not verify serviceability. Please try the address again shortly.',
          draftAddress: merged,
        };
        if (!res.valid) {
          return {
            kind: 'ask_followup',
            clearPending: true,
            reply: enforceNoForbiddenPromises(msgInvalidPincode(lang, merged.pincode, false, privateReview), lang),
            draftAddress: { ...merged, pincode: undefined },
          };
        }
        if (!res.serviceable) {
          return {
            kind: 'ask_followup',
            clearPending: true,
            reply: enforceNoForbiddenPromises(msgInvalidPincode(lang, merged.pincode, true, privateReview), lang),
            draftAddress: { ...merged, pincode: undefined },
          };
        }
      }
    }

    if (missing.length > 0) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(privateReview ? 'Please complete the required fields in the private address form.' : msgAskMissingAddress(lang, missing), lang),
        draftAddress: merged,
      };
    }

    const payload = {
      line1: merged.line1!,
      landmark: merged.landmark!,
      city: merged.city!,
      pincode: merged.pincode!,
    };
    const pending: PendingAction = {
      type: 'address_update',
      payload,
      idempotency_key: makeIdempotencyKey(c.awb, 'address', payload),
      summary_text: 'Review address correction',
    };
    return {
      kind: 'propose_action',
      reply: enforceNoForbiddenPromises(c.demo_session_id ? msgReviewAddress(lang) : msgConfirmAddress(lang, payload), lang),
      pending,
      draftAddress: null,
    };
  }

  // 9. Re-attempt date & slot flow.
  if (dateEx.invalidReason || negatedSchedule) {
    return {
      kind: 'ask_followup',
      clearPending: true,
      draftReattemptDate: null,
      reply: enforceNoForbiddenPromises(
        msgInvalidDate(lang, dateEx.invalidReason ?? 'AMBIGUOUS', getValidReattemptDates(now)),
        lang,
      ),
    };
  }

  if (slotEx.issue) {
    return {
      kind: 'ask_followup',
      clearPending: true,
      draftReattemptDate: dateEx.date ?? c.draft_reattempt_date,
      reply: enforceNoForbiddenPromises(
        lang === 'en' && slotEx.issue === 'night'
          ? 'Sorry, night deliveries are not available. Please choose morning, afternoon, or evening.'
          : `${msgBroadSlots(lang)} ${msgAskClarify(lang, c.reason_code)}`,
        lang,
      ),
    };
  }

  if (dateEx.date || slotEx.slot) {
    if (!brandConfig.allowed_actions.includes('reattempt')) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        reply: enforceNoForbiddenPromises(msgActionDisabledForBrand(lang, c.brand, 're-attempt'), lang),
        needsAttentionReason: 'brand_policy_disallows_reattempt',
      };
    }
    const validDates = getValidReattemptDates(now);
    const previousDate = c.pending_action?.type === 'reattempt' ? c.pending_action.payload.date : c.draft_reattempt_date;
    const chosenDate = dateEx.date ?? (previousDate && validDates.includes(previousDate) ? previousDate : null);
    const chosenSlot = slotEx.slot;

    if (!chosenDate) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        draftReattemptDate: null,
        reply: `${slotEx.clock ? msgBroadSlots(lang) + ' ' : ''}${msgInvalidDate(lang, 'AMBIGUOUS', validDates)}`,
      };
    }

    if (!chosenSlot) {
      return {
        kind: 'ask_followup',
        clearPending: true,
        draftReattemptDate: chosenDate,
        reply: enforceNoForbiddenPromises(
          lang === 'en'
            ? `Got it, ${chosenDate}. Which time slot works best: morning, afternoon, or evening?`
            : lang === 'hinglish'
              ? `Theek hai, ${chosenDate}. Kaunsa slot theek rahega: subah, dopahar ya shaam?`
              : lang === 'hi'
                ? `ठीक है, ${chosenDate}। कौन-सा समय सही रहेगा: सुबह, दोपहर या शाम?`
                : `சரி, ${chosenDate}. எந்த நேரம் வசதியானது: காலை, மதியம் அல்லது மாலை?`,
          lang,
        ),
      };
    }

    if (!validateSlot(chosenSlot)) {
      return {
        kind: 'ask_followup',
        reply: enforceNoForbiddenPromises(msgAskClarify(lang, c.reason_code), lang),
      };
    }

    // Prevent silent double-booking or conflicting overwrites when a re-attempt is already confirmed.
    if (c.tms_next_attempt?.date && c.tms_next_attempt?.slot) {
      if (c.tms_next_attempt.date === chosenDate && c.tms_next_attempt.slot === chosenSlot) {
        return {
          kind: 'already_scheduled',
          existing: { date: c.tms_next_attempt.date, slot: c.tms_next_attempt.slot },
          requested: { date: chosenDate, slot: chosenSlot },
        };
      }
      return {
        kind: 'reschedule_change_request',
        existing: { date: c.tms_next_attempt.date, slot: c.tms_next_attempt.slot },
        requested: { date: chosenDate, slot: chosenSlot },
      };
    }

    const payload = { date: chosenDate, slot: chosenSlot, note: 'Customer confirmed via DellOS NDR Rescue' };
    const pending: PendingAction = {
      type: 'reattempt',
      payload,
      idempotency_key: makeIdempotencyKey(c.awb, 'reattempt', { date: chosenDate, slot: chosenSlot }),
      summary_text: `Re-attempt on ${chosenDate} (${chosenSlot})`,
    };
    return {
      kind: 'propose_action',
      reply: enforceNoForbiddenPromises(
        `${slotEx.clock ? msgBroadSlots(lang) + ' ' : ''}${msgConfirmReattempt(lang, chosenDate, chosenSlot)}`,
        lang,
      ),
      pending,
    };
  }

  // 10. Customer disputes courier's reported failure reason (only when no concrete booking action was parsed above).
  if (courierDispute) {
    return {
      kind: 'dispute_reason',
      reply: enforceNoForbiddenPromises(msgDisputeAcknowledged(lang, c.awb), lang),
    };
  }

  // 11. Unclear fallback.
  return {
    kind: 'ask_followup',
    reply: enforceNoForbiddenPromises(msgAskClarify(lang, c.reason_code), lang),
    markUnclear: true,
    clearPending: true,
    needsAttentionReason: c.unclear_count + 1 >= 2 ? 'repeated_unclear_replies' : undefined,
  };
}
