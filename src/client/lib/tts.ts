import type { Language } from '../../shared/types';
import { isNativeAndroid } from './platform';
import { toast } from './toast';

let cachedVoices: SpeechSynthesisVoice[] = [];
let configuredTtsRate = 1.0;

export function setTtsRate(rate: number): void {
  if (typeof rate === 'number' && Number.isFinite(rate)) {
    configuredTtsRate = Math.min(1.5, Math.max(0.5, Number(rate.toFixed(2))));
  }
}

export function getTtsRate(): number {
  return configuredTtsRate;
}

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  const list = window.speechSynthesis.getVoices();
  if (list.length > 0) {
    cachedVoices = list;
  }
  return cachedVoices;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  refreshVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => {
    refreshVoices();
  });
}

function pickBestVoice(lang: Language): SpeechSynthesisVoice | null {
  const voices = refreshVoices();
  const prefix = lang === 'fr' ? 'fr' : 'en';
  const matching = voices.filter((v) =>
    v.lang.toLowerCase().startsWith(prefix)
  );

  // Ưu tiên giọng đọc Microsoft Natural chất lượng cao có sẵn trên Edge / Windows
  return (
    matching.find((v) => /natural/i.test(v.name)) ||
    matching.find((v) => /microsoft/i.test(v.name)) ||
    matching[0] ||
    null
  );
}

function speakNativeAndroid(text: string, lang: Language, rate: number): void {
  const bcpLang = lang === 'fr' ? 'fr-FR' : 'en-US';
  import('@capacitor-community/text-to-speech')
    .then(async ({ TextToSpeech }) => {
      await TextToSpeech.stop().catch(() => undefined);
      await TextToSpeech.speak({
        text: text.trim(),
        lang: bcpLang,
        rate,
        pitch: 1.0,
        volume: 1.0,
        category: 'ambient',
      });
    })
    .catch((err) => {
      toast.warning('Không thể phát âm bằng Android TTS', {
        description: err instanceof Error ? err.message : String(err),
        hint: 'Kiểm tra Settings → Accessibility / Text-to-speech trên Galaxy A56 đã cài giọng đọc EN/FR chưa.',
      });
    });
}

function speakInternal(text: string, lang: Language, rate = 0.95): void {
  if (typeof window === 'undefined' || !text.trim()) {
    return;
  }

  if (isNativeAndroid()) {
    speakNativeAndroid(text, lang, rate);
    return;
  }

  if (!('speechSynthesis' in window)) {
    toast.warning('Trình duyệt không hỗ trợ phát âm (Web Speech API)', {
      hint: 'Hãy mở ứng dụng bằng Microsoft Edge trên Windows để sử dụng giọng đọc tự nhiên.',
    });
    return;
  }

  try {
    // Ngắt ngay âm cũ nếu người dùng bấm nghe liên tiếp
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text.trim());
    utterance.lang = lang === 'fr' ? 'fr-FR' : 'en-US';
    utterance.rate = rate;
    const voice = pickBestVoice(lang);
    if (voice) {
      utterance.voice = voice;
    }
    utterance.onerror = (ev) => {
      if (ev.error === 'interrupted' || ev.error === 'canceled') {
        return;
      }
      toast.warning('Không thể phát âm câu/từ này', {
        description: `Trình đọc giọng nói báo lỗi: ${ev.error}`,
        hint:
          lang === 'fr'
            ? 'Kiểm tra xem Windows đã cài gói giọng đọc French (France) trong Settings → Time & Language → Speech chưa.'
            : 'Kiểm tra gói giọng đọc English trong Windows Settings → Time & Language → Speech.',
      });
    };
    window.speechSynthesis.speak(utterance);
  } catch (err) {
    toast.error('Lỗi khởi tạo bộ phát âm', {
      description: err instanceof Error ? err.message : String(err),
    });
  }
}

function normalizeForSpeech(rawText: string): string {
  // Bỏ hậu tố tùy chọn trong ngoặc đơn kiểu Pháp như `prêt(e)` -> `prêt`, `un(e)` -> `un` để TTS đọc tự nhiên
  return rawText.replace(/([a-zA-ZÀ-ÿœŒæÆ])\([a-zA-ZÀ-ÿœŒæÆ]{1,4}\)/gu, '$1');
}

/**
 * Đọc toàn bộ câu hoàn chỉnh — CHỈ gọi khi người dùng bấm nút Loa `🔊` (hoặc phím `Alt+S`) trong Khung Chữ Nhật Xanh.
 */
export function speakFullSentence(
  fullTargetText: string,
  lang: Language,
  rateOverride?: number
): void {
  const rate =
    typeof rateOverride === 'number' && Number.isFinite(rateOverride)
      ? Math.min(1.5, Math.max(0.5, rateOverride))
      : configuredTtsRate;
  speakInternal(normalizeForSpeech(fullTargetText), lang, rate);
}

export const speakSentence = speakFullSentence;

/**
 * Đọc riêng 1 từ khi người dùng click chuột trực tiếp vào từ đó bên trong Khung Chữ Nhật Xanh.
 * Tự động gọt dấu câu mép ngoài (`, . ? ! « » "`) nhưng giữ nguyên dấu nháy/gạch nối bên trong (`l'école`, `Qu'est-ce`).
 */
export function speakClickedWord(
  rawWordToken: string,
  lang: Language,
  rateOverride?: number
): void {
  const cleaned = normalizeForSpeech(rawWordToken).replace(
    /^[,.;:?!()"«»“”„…—–\-]+|[,.;:?!()"«»“”„…—–\-]+$/g,
    ''
  );
  if (!cleaned) return;
  const baseRate =
    typeof rateOverride === 'number' && Number.isFinite(rateOverride)
      ? Math.min(1.5, Math.max(0.5, rateOverride))
      : configuredTtsRate;
  speakInternal(cleaned, lang, Math.max(0.5, Number((baseRate * 0.95).toFixed(2))));
}

export const speakWord = speakClickedWord;
