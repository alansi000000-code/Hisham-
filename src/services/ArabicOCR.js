import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";
import jpeg from "jpeg-js";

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
const DETECTION_SIZE = 640;
const RECOGNITION_HEIGHT = 48;
const DETECTION_THRESHOLD = 0.30;

let servicePromise;
let debugLogQueue = Promise.resolve();
const OCR_DEBUG_FILE = `${FileSystem.documentDirectory}ocr_debug.txt`;

/**
 * Persist one OCR diagnostic step before the caller continues.
 * The queue prevents concurrent OCR callbacks from overwriting each other.
 */
export async function logStep(message) {
  const writeOperation = async () => {
    try {
      let previous = "";
      try {
        previous = await FileSystem.readAsStringAsync(OCR_DEBUG_FILE, { encoding: FileSystem.EncodingType.UTF8 });
      } catch {
        previous = "";
      }
      const timestamp = new Date().toISOString();
      await FileSystem.writeAsStringAsync(
        OCR_DEBUG_FILE,
        `${previous}${timestamp} ${message}\n`,
        { encoding: FileSystem.EncodingType.UTF8 },
      );
    } catch {
      // Diagnostics must never interrupt or crash the OCR flow.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  };
  debugLogQueue = debugLogQueue.then(writeOperation, writeOperation);
  await debugLogQueue;
}

function base64ToArrayBuffer(value) {
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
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

async function localFileToArrayBuffer(uri) {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return base64ToArrayBuffer(base64);
}

async function prepareLocalJpeg(uri) {
  await FileSystem.makeDirectoryAsync(OCR_CACHE_DIRECTORY, { intermediates: true });
  const transformed = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: 800 } }],
    { compress: 0.92, format: ImageManipulator.SaveFormat.JPEG },
  );
  const targetUri = `${OCR_CACHE_DIRECTORY}input-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
  await FileSystem.copyAsync({ from: transformed.uri, to: targetUri });
  const info = await FileSystem.getInfoAsync(targetUri);
  if (!info.exists || (info.size || 0) === 0) throw new Error("تعذر إنشاء ملف JPEG محلي صالح للصورة");
  return targetUri;
}

function utf8Decode(buffer) {
  let text = "";
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index++];
    if (first < 0x80) { text += String.fromCharCode(first); continue; }
    if ((first & 0xe0) === 0xc0) {
      const second = bytes[index++] & 0x3f;
      text += String.fromCharCode(((first & 0x1f) << 6) | second);
      continue;
    }
    if ((first & 0xf0) === 0xe0) {
      const second = bytes[index++] & 0x3f;
      const third = bytes[index++] & 0x3f;
      text += String.fromCharCode(((first & 0x0f) << 12) | (second << 6) | third);
      continue;
    }
    const second = bytes[index++] & 0x3f;
    const third = bytes[index++] & 0x3f;
    const fourth = bytes[index++] & 0x3f;
    const codePoint = ((first & 0x07) << 18) | (second << 12) | (third << 6) | fourth;
    text += String.fromCodePoint(codePoint);
  }
  return text;
}

function readDictionary(buffer) {
  const text = utf8Decode(buffer);
  return text.split(/\r?\n/);
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function resizeRgb(source, width, height, targetWidth, targetHeight) {
  const output = new Uint8Array(targetWidth * targetHeight * 3);
  const scaleX = width / targetWidth;
  const scaleY = height / targetHeight;
  for (let y = 0; y < targetHeight; y += 1) {
    const sourceY = Math.min(height - 1, Math.floor(y * scaleY));
    for (let x = 0; x < targetWidth; x += 1) {
      const sourceX = Math.min(width - 1, Math.floor(x * scaleX));
      const sourceOffset = (sourceY * width + sourceX) * 3;
      const targetOffset = (y * targetWidth + x) * 3;
      output[targetOffset] = source[sourceOffset];
      output[targetOffset + 1] = source[sourceOffset + 1];
      output[targetOffset + 2] = source[sourceOffset + 2];
    }
  }
  return output;
}

function adaptiveNormalizeRgb(rgb) {
  let sum = 0;
  let sumSquares = 0;
  const pixels = rgb.length / 3;
  for (let index = 0; index < rgb.length; index += 3) {
    const luminance = 0.299 * rgb[index] + 0.587 * rgb[index + 1] + 0.114 * rgb[index + 2];
    sum += luminance;
    sumSquares += luminance * luminance;
  }
  const mean = sum / Math.max(1, pixels);
  const deviation = Math.sqrt(Math.max(1, sumSquares / Math.max(1, pixels) - mean * mean));
  const output = new Float32Array(rgb.length);
  for (let index = 0; index < rgb.length; index += 3) {
    const luminance = 0.299 * rgb[index] + 0.587 * rgb[index + 1] + 0.114 * rgb[index + 2];
    const contrast = clamp((luminance - mean) * (48 / deviation) + 128, 0, 255);
    const ratio = luminance > 1 ? contrast / luminance : 1;
    output[index] = (clamp(rgb[index] * ratio, 0, 255) / 255 - 0.5) / 0.5;
    output[index + 1] = (clamp(rgb[index + 1] * ratio, 0, 255) / 255 - 0.5) / 0.5;
    output[index + 2] = (clamp(rgb[index + 2] * ratio, 0, 255) / 255 - 0.5) / 0.5;
  }
  return output;
}

function rgbToTensor(rgb, width, height) {
  const normalized = adaptiveNormalizeRgb(rgb);
  const plane = width * height;
  const tensorData = new Float32Array(plane * 3);
  for (let index = 0; index < plane; index += 1) {
    tensorData[index] = normalized[index * 3];
    tensorData[plane + index] = normalized[index * 3 + 1];
    tensorData[plane * 2 + index] = normalized[index * 3 + 2];
  }
  return tensorData;
}

function letterbox(image) {
  const scale = Math.min(DETECTION_SIZE / image.width, DETECTION_SIZE / image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const resized = resizeRgb(image.data, image.width, image.height, width, height);
  const canvas = new Uint8Array(DETECTION_SIZE * DETECTION_SIZE * 3);
  canvas.fill(255);
  const offsetX = Math.floor((DETECTION_SIZE - width) / 2);
  const offsetY = Math.floor((DETECTION_SIZE - height) / 2);
  for (let y = 0; y < height; y += 1) {
    const from = y * width * 3;
    const to = ((y + offsetY) * DETECTION_SIZE + offsetX) * 3;
    canvas.set(resized.subarray(from, from + width * 3), to);
  }
  return { data: canvas, width, height, offsetX, offsetY, scale };
}

function connectedComponents(probabilities, width, height) {
  const visited = new Uint8Array(width * height);
  const boxes = [];
  const queue = new Int32Array(width * height);
  for (let start = 0; start < probabilities.length; start += 1) {
    if (visited[start] || probabilities[start] < DETECTION_THRESHOLD) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let minX = start % width;
    let maxX = minX;
    let minY = Math.floor(start / width);
    let maxY = minY;
    let area = 0;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      area += 1;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx; const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (!visited[next] && probabilities[next] >= DETECTION_THRESHOLD) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
      }
    }
    if (area >= 8 && maxX - minX >= 2 && maxY - minY >= 2) {
      boxes.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
    }
  }
  return boxes;
}

function mapDetectionBox(box, image, letterboxed) {
  const unclipX = box.width * 0.3;
  const unclipY = box.height * 0.3;
  const x = (box.x - unclipX - letterboxed.offsetX) / letterboxed.scale;
  const y = (box.y - unclipY - letterboxed.offsetY) / letterboxed.scale;
  const right = (box.x + box.width + unclipX - letterboxed.offsetX) / letterboxed.scale;
  const bottom = (box.y + box.height + unclipY - letterboxed.offsetY) / letterboxed.scale;
  const left = clamp(x, 0, image.width);
  const top = clamp(y, 0, image.height);
  return { x: left, y: top, width: clamp(right, left, image.width) - left, height: clamp(bottom, top, image.height) - top };
}

function cropRgb(image, box) {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(image.width, Math.ceil(box.x + box.width));
  const y1 = Math.min(image.height, Math.ceil(box.y + box.height));
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const output = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const from = ((y + y0) * image.width + x0) * 3;
    output.set(image.data.subarray(from, from + width * 3), y * width * 3);
  }
  return { data: output, width, height };
}

function decodeCtc(data, dims, dictionary) {
  const steps = dims[1] || 0;
  const classes = dims[2] || 0;
  let text = "";
  let previous = -1;
  for (let step = 0; step < steps; step += 1) {
    let best = 0;
    let score = data[step * classes] || 0;
    for (let cls = 1; cls < classes; cls += 1) {
      const candidate = data[step * classes + cls] || 0;
      if (candidate > score) { score = candidate; best = cls; }
    }
    if (best !== 0 && best !== previous) text += dictionary[best] || "";
    previous = best;
  }
  return text;
}

function nativeModelPath(uri) {
  return uri.replace(/^file:\/\//, "");
}

async function reportStatus(onStatus, message) {
  onStatus(message);
  const debugStep = {
    "STEP_0: بدء معالجة الصورة": "STEP_0",
    "[1] نسخ النماذج": "MODELS_COPIED",
    "[2] تحميل جلسة الكشف": "DET_LOADED",
    "[3] تحميل جلسة التعرف": "REC_LOADED",
    "[5] تشغيل الكشف": "DET_RUN",
    "[6] تشغيل التعرف": "REC_RUN",
  }[message];
  if (debugStep) await logStep(debugStep);
  await new Promise((resolve) => setTimeout(resolve, 100));
}

function createValidatedTensor(data, dims, label) {
  const expectedLength = dims.reduce((product, dimension) => product * dimension, 1);
  if (data.length !== expectedLength) {
    throw new Error(`${label}: حجم البيانات ${data.length} لا يطابق الأبعاد المتوقعة ${expectedLength}`);
  }
  return new ort.Tensor("float32", data, dims);
}

async function createEngine(onStatus = () => {}) {
  await reportStatus(onStatus, "[1] نسخ النماذج");
  const localFiles = await Promise.all(MODEL_FILES.map(({ moduleId, name, minimumBytes }) => ensureLocalAsset(moduleId, name, minimumBytes)));
  const detPath = nativeModelPath(localFiles[0]);
  const recPath = nativeModelPath(localFiles[1]);
  await logStep("BEFORE_ORT_REQUIRE");
  let ort;
  try {
    const rawOrt = require("onnxruntime-react-native");
    ort = rawOrt?.InferenceSession ? rawOrt : rawOrt?.default;
    await logStep("ORT_KEYS:" + Object.keys(ort || {}).join(","));
    if (!ort?.InferenceSession) throw new Error("ONNX InferenceSession missing");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await logStep(`ORT_REQUIRE_ERROR: ${message}`);
    throw error;
  }
  await reportStatus(onStatus, "[2] تحميل جلسة الكشف");
  let detection;
  try {
    detection = await ort.InferenceSession.create(detPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await logStep(`DET_CREATE_ERROR: ${message}`);
    detection = await ort.InferenceSession.create(localFiles[0]);
  }
  await reportStatus(onStatus, "[3] تحميل جلسة التعرف");
  let recognition;
  try {
    recognition = await ort.InferenceSession.create(recPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await logStep(`REC_CREATE_ERROR: ${message}`);
    recognition = await ort.InferenceSession.create(localFiles[1]);
  }
  const dictionaryBuffer = await localFileToArrayBuffer(localFiles[2]);
  const dictionary = readDictionary(dictionaryBuffer);
  if (!dictionary.length) throw new Error("قاموس OCR فارغ");
  return { ort, detection, recognition, dictionary };
}

async function getEngine(onStatus = () => {}) {
  if (!servicePromise) {
    servicePromise = createEngine(onStatus).catch((error) => { servicePromise = undefined; throw error; });
  }
  return servicePromise;
}

async function detectLines(engine, image, onStatus = () => {}) {
  await reportStatus(onStatus, "[5] تشغيل الكشف");
  const boxed = letterbox(image);
  const inputName = engine.detection.inputNames[0];
  const outputName = engine.detection.outputNames[0];
  if (!inputName || !outputName) throw new Error("نموذج الكشف لا يحتوي على أسماء مداخل أو مخارج");
  const detectionData = rgbToTensor(boxed.data, DETECTION_SIZE, DETECTION_SIZE);
  const input = createValidatedTensor(detectionData, [1, 3, DETECTION_SIZE, DETECTION_SIZE], "Tensor الكشف");
  const outputs = await engine.detection.run({ [inputName]: input });
  const output = outputs[outputName];
  if (!output || output.dims.length < 4) throw new Error("خرج نموذج الكشف غير صالح");
  const probabilityMap = output.data;
  const outputHeight = output.dims[output.dims.length - 2];
  const outputWidth = output.dims[output.dims.length - 1];
  const boxes = connectedComponents(probabilityMap, outputWidth, outputHeight);
  return boxes.map((box) => mapDetectionBox({
    x: box.x * DETECTION_SIZE / outputWidth,
    y: box.y * DETECTION_SIZE / outputHeight,
    width: box.width * DETECTION_SIZE / outputWidth,
    height: box.height * DETECTION_SIZE / outputHeight,
  }, image, boxed));
}

async function recognizeCrop(engine, image, box, onStatus = () => {}) {
  const crop = cropRgb(image, box);
  const width = Math.max(16, Math.min(320, Math.ceil((crop.width * RECOGNITION_HEIGHT / crop.height) / 16) * 16));
  const resized = resizeRgb(crop.data, crop.width, crop.height, width, RECOGNITION_HEIGHT);
  const inputName = engine.recognition.inputNames[0];
  const outputName = engine.recognition.outputNames[0];
  const recognitionData = rgbToTensor(resized, width, RECOGNITION_HEIGHT);
  const input = createValidatedTensor(recognitionData, [1, 3, RECOGNITION_HEIGHT, width], "Tensor التعرف");
  await reportStatus(onStatus, "[6] تشغيل التعرف");
  const outputs = await engine.recognition.run({ [inputName]: input });
  const output = outputs[outputName];
  if (!output || output.dims.length !== 3) throw new Error("خرج نموذج التعرف غير صالح");
  return decodeCtc(output.data, output.dims, engine.dictionary);
}

function normalizeDigits(value) {
  return value.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function cleanForCsv(value) {
  return normalizeDigits(value).replace(/(?<=\d)[٫،](?=\d)/g, ".").replace(/[|_~,،]/g, "").replace(/[ \t]+/g, " ").trim();
}

function sortResults(results) {
  const averageHeight = results.length ? results.reduce((sum, item) => sum + item.box.height, 0) / results.length : 0;
  const tolerance = Math.max(2, averageHeight * 0.6);
  const lines = [];
  for (const item of results) {
    let line = lines.find((candidate) => Math.abs(candidate.top - item.box.y) <= tolerance);
    if (!line) { line = { top: item.box.y, items: [] }; lines.push(line); }
    line.items.push(item);
    line.top = line.items.reduce((sum, entry) => sum + entry.box.y, 0) / line.items.length;
  }
  return lines.sort((a, b) => a.top - b.top).map((line) => line.items.sort((a, b) => b.box.x - a.box.x).map((item) => cleanForCsv(item.text)).filter(Boolean).join(" ")).filter(Boolean).join("\n");
}

/**
 * @param {string} uri
 * @param {(stepMessage: string) => void} [onStatus]
 */
export async function recognizeArabicOCR(uri, onStatus = () => {}) {
  await reportStatus(onStatus, "STEP_0: بدء معالجة الصورة");
  const localJpegUri = await prepareLocalJpeg(uri);
  try {
    await reportStatus(onStatus, "[4] فك تشفير الصورة");
    const jpegBytes = new Uint8Array(await localFileToArrayBuffer(localJpegUri));
    const decoded = jpeg.decode(jpegBytes, { useTArray: true });
    const pixelCount = decoded.width * decoded.height;
    const expectedRgbaLength = pixelCount * 4;
    if (!decoded.width || !decoded.height || decoded.data.length !== expectedRgbaLength) {
      throw new Error("بيانات JPEG المفكوكة غير صالحة أو لا تحتوي على 4 قنوات RGBA");
    }
    const rgb = new Uint8Array(pixelCount * 3);
    for (let source = 0, target = 0; source < expectedRgbaLength; source += 4, target += 3) {
      rgb[target] = decoded.data[source];
      rgb[target + 1] = decoded.data[source + 1];
      rgb[target + 2] = decoded.data[source + 2];
    }
    const image = { width: decoded.width, height: decoded.height, data: rgb };
    const engine = await getEngine(onStatus);
    const boxes = await detectLines(engine, image, onStatus);
    const results = [];
    for (const box of boxes) results.push({ box, text: await recognizeCrop(engine, image, box, onStatus) });
    return sortResults(results);
  } finally {
    await FileSystem.deleteAsync(localJpegUri, { idempotent: true });
  }
}

export async function destroyArabicOCR() {
  servicePromise = undefined;
}
