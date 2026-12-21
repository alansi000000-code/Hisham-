import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";

const DETECTION_MODEL = require("../../assets/models/det.onnx");
const RECOGNITION_MODEL = require("../../assets/models/arabic_rec.onnx");
const DICTIONARY_MODEL = require("../../assets/models/arabic_dict.txt");
const MODEL_DIRECTORY = `${FileSystem.documentDirectory}hishflow-models/`;
const OCR_CACHE_DIRECTORY = `${FileSystem.cacheDirectory}hishflow-ocr/`;
const MODEL_FILES = [
  { moduleId: DETECTION_MODEL, name: "det.onnx", minimumBytes: 1024 * 1024 },
  { moduleId: RECOGNITION_MODEL, name: "arabic_rec.onnx", minimumBytes: 1024 * 1024 },
  { moduleId: DICTIONARY_MODEL, name: "arabic_dict.txt", minimumBytes: 128 },
];

let debugLogQueue = Promise.resolve();
const OCR_DEBUG_FILE = `${FileSystem.documentDirectory}ocr_debug.txt`;

export async function logStep(message) {
  const writeOperation = async () => {
    try {
      let previous = "";
      if (message !== "STEP_0") {
        try {
          previous = await FileSystem.readAsStringAsync(OCR_DEBUG_FILE, { encoding: FileSystem.EncodingType.UTF8 });
        } catch {
          previous = "";
        }
      }
      await FileSystem.writeAsStringAsync(
        OCR_DEBUG_FILE,
        `${previous}${new Date().toISOString()} ${message}\n`,
        { encoding: FileSystem.EncodingType.UTF8 },
      );
    } catch {
      // Diagnostics must never interrupt the OCR flow.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  };
  debugLogQueue = debugLogQueue.then(writeOperation, writeOperation);
  await debugLogQueue;
}

async function ensureLocalAsset(moduleId, name, minimumBytes) {
  await FileSystem.makeDirectoryAsync(MODEL_DIRECTORY, { intermediates: true });
  const targetUri = `${MODEL_DIRECTORY}${name}`;
  const existing = await FileSystem.getInfoAsync(targetUri);
  if (!existing.exists || (existing.size || 0) < minimumBytes) {
    const asset = Asset.fromModule(moduleId);
    await asset.downloadAsync();
    const sourceUri = asset.localUri || asset.uri;
    await FileSystem.deleteAsync(targetUri, { idempotent: true });
    await FileSystem.copyAsync({ from: sourceUri, to: targetUri });
  }
  const verified = await FileSystem.getInfoAsync(targetUri);
  if (!verified.exists || (verified.size || 0) < minimumBytes) {
    throw new Error(`ملف نموذج OCR المحلي غير صالح: ${name}`);
  }
  return targetUri;
}

async function prepareLocalJpeg(uri) {
  await FileSystem.makeDirectoryAsync(OCR_CACHE_DIRECTORY, { intermediates: true });
  const transformed = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: 960 } }],
    { compress: 0.92, format: ImageManipulator.SaveFormat.JPEG },
  );
  const targetUri = `${OCR_CACHE_DIRECTORY}input-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
  await FileSystem.copyAsync({ from: transformed.uri, to: targetUri });
  const info = await FileSystem.getInfoAsync(targetUri);
  if (!info.exists || (info.size || 0) === 0) throw new Error("تعذر إنشاء ملف JPEG محلي صالح للصورة");
  return targetUri;
}

function nativePath(uri) {
  return uri.replace(/^file:\/\//, "");
}

function normalizeDigits(value) {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function isArabicConnectingCharacter(character) {
  return /[\u0600-\u06ff]/.test(character) && !/[اأإآدذرزوؤءةى]/.test(character);
}

function fixArabicWordFragmentation(value) {
  return value.replace(/([\u0600-\u06ff])\s+(?=[\u0600-\u06ff])/g, (match, previousCharacter) => (
    isArabicConnectingCharacter(previousCharacter) ? "" : match
  ));
}

function cleanForCsv(value) {
  return fixArabicWordFragmentation(normalizeDigits(value)
    .replace(/٫/g, ".")
    .replace(/(?<=\d)[,،](?=\d{3}(?!\d))/g, "")
    .replace(/(?<=\d)[,،](?=\d{2}(?!\d))/g, ".")
    .replace(/[|_~]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/الاحمالي|الإحمالى/g, "الإجمالي")
    .replace(/الصافى/g, "الصافي")
    .replace(/المبلع/g, "المبلغ")
    .replace(/التاربح/g, "التاريخ")
    .trim());
}

function sortResults(results) {
  const lines = [];
  for (const item of results) {
    const centerY = item.box.y + item.box.height / 2;
    let line = lines.find((candidate) => Math.abs(candidate.centerY - centerY) <= Math.max(2, candidate.height * 0.55));
    if (!line) {
      line = { centerY, height: item.box.height, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.centerY = line.items.reduce((sum, entry) => sum + entry.box.y + entry.box.height / 2, 0) / line.items.length;
    line.height = line.items.reduce((sum, entry) => sum + entry.box.height, 0) / line.items.length;
  }
  return lines
    .sort((a, b) => a.centerY - b.centerY)
    .map((line) => {
      const ordered = line.items.sort((a, b) => (b.box.x + b.box.width) - (a.box.x + a.box.width));
      return ordered
        .map((item, index) => {
          if (index === 0) return cleanForCsv(item.text);
          const previous = ordered[index - 1];
          const gap = previous.box.x - (item.box.x + item.box.width);
          const separator = gap > 0.25 * Math.max(previous.box.height, item.box.height) ? " " : "";
          return `${separator}${cleanForCsv(item.text)}`;
        })
        .join("");
    })
    .filter(Boolean)
    .map((line) => fixArabicWordFragmentation(line))
    .join("\n");
}

async function reportStatus(onStatus, message) {
  onStatus(message);
  const debugStep = {
    "STEP_0: بدء معالجة الصورة": "STEP_0",
    "[1] نسخ النماذج": "MODELS_COPIED",
    "[2] تحميل محرك OCR الأصلي": "NATIVE_ENGINE_READY",
    "[3] تشغيل الكشف والتعرف": "NATIVE_RECOGNIZE",
  }[message];
  if (debugStep) await logStep(debugStep);
  await new Promise((resolve) => setTimeout(resolve, 100));
}

/**
 * @param {string} uri
 * @param {(stepMessage: string) => void} [onStatus]
 */
export async function recognizeArabicOCR(uri, onStatus = () => {}) {
  await reportStatus(onStatus, "STEP_0: بدء معالجة الصورة");
  const localJpegUri = await prepareLocalJpeg(uri);
  try {
    await reportStatus(onStatus, "[1] نسخ النماذج");
    const localFiles = await Promise.all(
      MODEL_FILES.map(({ moduleId, name, minimumBytes }) => ensureLocalAsset(moduleId, name, minimumBytes)),
    );
    await reportStatus(onStatus, "[2] تحميل محرك OCR الأصلي");
    const { default: HishflowOcr } = await import("hishflow-ocr");
    if (!HishflowOcr?.recognize) throw new Error("وحدة OCR الأصلية غير متاحة");
    await reportStatus(onStatus, "[3] تشغيل الكشف والتعرف");
    const nativeResults = await HishflowOcr.recognize(
      nativePath(localJpegUri),
      nativePath(localFiles[0]),
      nativePath(localFiles[1]),
      nativePath(localFiles[2]),
    );
    const results = (Array.isArray(nativeResults) ? nativeResults : []).map((item) => ({
      text: String(item?.text || ""),
      box: {
        x: Number(item?.x || 0),
        y: Number(item?.y || 0),
        width: Number(item?.width || 0),
        height: Number(item?.height || 0),
      },
    }));
    return sortResults(results);
  } finally {
    await FileSystem.deleteAsync(localJpegUri, { idempotent: true });
  }
}

export async function destroyArabicOCR() {
  // The native module owns and closes its ONNX sessions per recognition call.
}
