import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";

const DETECTION_MODEL = require("../../assets/models/det.onnx");
const RECOGNITION_MODEL = require("../../assets/models/arabic_rec.onnx");
const DICTIONARY_MODEL = require("../../assets/models/arabic_dict.txt");

let servicePromise;

function base64ToArrayBuffer(value) {
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function assetToArrayBuffer(moduleId) {
  const asset = Asset.fromModule(moduleId);
  await asset.downloadAsync();
  const uri = asset.localUri || asset.uri;
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return base64ToArrayBuffer(base64);
}

async function uriToArrayBuffer(uri) {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return base64ToArrayBuffer(base64);
}

async function getService() {
  if (!servicePromise) {
    servicePromise = (async () => {
      const [{ PaddleOcrService }, detection, recognition, dictionary] = await Promise.all([
        Promise.resolve(require("ppu-paddle-ocr/mobile")),
        assetToArrayBuffer(DETECTION_MODEL),
        assetToArrayBuffer(RECOGNITION_MODEL),
        assetToArrayBuffer(DICTIONARY_MODEL),
      ]);
      const service = new PaddleOcrService({
        model: {
          detection,
          recognition,
          charactersDictionary: dictionary,
        },
        session: { executionProviders: ["cpu"] },
        detection: { maxSideLength: 1920 },
        recognition: { strategy: "per-box", minimumConfidence: 0.15 },
      });
      await service.initialize();
      return service;
    })().catch((error) => {
      servicePromise = undefined;
      throw error;
    });
  }
  return servicePromise;
}

function normalizeDigits(value) {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function cleanForCsv(value) {
  const digits = normalizeDigits(value);
  return digits
    .replace(/(?<=\d)[٫](?=\d)/g, ".")
    .replace(/[|_~,،]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function sortArabicResults(results) {
  const averageHeight = results.length
    ? results.reduce((sum, item) => sum + item.box.height, 0) / results.length
    : 0;
  const tolerance = Math.max(2, averageHeight * 0.6);
  const lines = [];

  for (const item of results) {
    const top = item.box.y;
    let line = lines.find((candidate) => Math.abs(candidate.top - top) <= tolerance);
    if (!line) {
      line = { top, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.top = line.items.reduce((sum, entry) => sum + entry.box.y, 0) / line.items.length;
  }

  return lines
    .sort((a, b) => a.top - b.top)
    .map((line) => line.items
      .sort((a, b) => b.box.x - a.box.x)
      .map((item) => cleanForCsv(item.text))
      .filter(Boolean)
      .join(" "))
    .filter(Boolean)
    .join("\n");
}

export async function recognizeArabicOCR(uri) {
  const prepared = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: 1280 } }],
    { compress: 0.92, format: ImageManipulator.SaveFormat.JPEG },
  );
  const image = await uriToArrayBuffer(prepared.uri);
  const result = await (await getService()).recognize(image, {
    strategy: "per-box",
    minimumConfidence: 0.15,
  });
  return sortArabicResults(result.results || []);
}

export async function destroyArabicOCR() {
  if (servicePromise) {
    const service = await servicePromise;
    await service.destroy();
    servicePromise = undefined;
  }
}
