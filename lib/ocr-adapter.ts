import { Platform } from "react-native";

export type OcrResult = {
  text: string;
  engine: string;
};

/**
 * Keeps the existing application OCR contract while routing native reads to
 * the bundled Arabic PaddleOCR engine. The web preview remains a local fixture.
 */
export async function recognizeLocalText(
  uri: string,
  previewName = "صورة إشعار",
  onStatus?: (stepMessage: string) => void,
): Promise<OcrResult> {
  if (Platform.OS === "web") {
    const { DEMO_OCR_TEXT } = await import("@/lib/notification-parser");
    return { text: DEMO_OCR_TEXT, engine: `معاينة محلية — ${previewName}` };
  }

  try {
    const { recognizeArabicOCR } = await import("@/src/services/ArabicOCR");
    const text = await recognizeArabicOCR(uri, onStatus);
    return { text: text.trim(), engine: "PaddleOCR عربي محلي — معالجة دون اتصال" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر تشغيل محرك OCR المحلي";
    throw new Error(message);
  }
}
