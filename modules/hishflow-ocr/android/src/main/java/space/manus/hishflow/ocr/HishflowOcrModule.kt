package space.manus.hishflow.ocr

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.FloatBuffer
import java.nio.charset.StandardCharsets
import java.text.Normalizer
import java.util.ArrayDeque
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class HishflowOcrModule : Module() {
  private val detectionSize = 960

  override fun definition() = ModuleDefinition {
    Name("HishflowOcr")

    AsyncFunction("recognize") { imagePath: String, detPath: String, recPath: String, dictPath: String ->
      recognize(imagePath, detPath, recPath, dictPath)
    }
  }

  private data class Box(val x: Float, val y: Float, val width: Float, val height: Float)
  private data class Letterboxed(val bitmap: Bitmap, val scale: Float, val offsetX: Float, val offsetY: Float)

  private fun cleanPath(path: String): String = path.removePrefix("file://")

  private fun recognize(imagePath: String, detPath: String, recPath: String, dictPath: String): List<Map<String, Any>> {
    val image = BitmapFactory.decodeFile(cleanPath(imagePath))
      ?: throw IllegalArgumentException("تعذر فك ملف الصورة المحلي")
    val environment = OrtEnvironment.getEnvironment()
    val detectionOptions = OrtSession.SessionOptions()
    val recognitionOptions = OrtSession.SessionOptions()
    val detectionSession = environment.createSession(cleanPath(detPath), detectionOptions)
    val recognitionSession = environment.createSession(cleanPath(recPath), recognitionOptions)
    return try {
      val dictionary = readDictionary(dictPath)
      val detected = detectLines(environment, detectionSession, image)
      detected.map { box ->
        val text = recognizeCrop(environment, recognitionSession, image, box, dictionary)
        mapOf(
          "text" to text,
          "x" to box.x.toDouble(),
          "y" to box.y.toDouble(),
          "width" to box.width.toDouble(),
          "height" to box.height.toDouble(),
        )
      }
    } finally {
      detectionSession.close()
      recognitionSession.close()
      detectionOptions.close()
      recognitionOptions.close()
      image.recycle()
    }
  }

  private fun readDictionary(path: String): List<String> {
    val lines = File(cleanPath(path)).readBytes().toString(StandardCharsets.UTF_8)
      .split("\\r?\\n".toRegex())
      .map { it.trimEnd('\r') }
      .filter { it.isNotEmpty() }
    return listOf("") + lines
  }

  private fun detectLines(environment: OrtEnvironment, session: OrtSession, source: Bitmap): List<Box> {
    val letterboxed = makeLetterbox(source, detectionSize)
    val inputData = bitmapToChw(letterboxed.bitmap, detectionSize, detectionSize)
    val inputName = session.inputNames.first()
    val outputName = session.outputNames.first()
    OnnxTensor.createTensor(environment, FloatBuffer.wrap(inputData), longArrayOf(1, 3, detectionSize.toLong(), detectionSize.toLong())).use { input ->
      session.run(mapOf(inputName to input)).use { result ->
        val rawValue = result.get(outputName).orElse(null) ?: result.firstOrNull()?.value
        val tensor = rawValue as? OnnxTensor
          ?: throw IllegalStateException("خرج النموذج ليس Tensor: ${rawValue?.javaClass?.name}")
        val output = readTensor(tensor)
        val dims = tensor.info.shape
        if (dims.size < 2) throw IllegalStateException("أبعاد خرج الكشف غير صالحة")
        val height = dims[dims.size - 2].toInt()
        val width = dims[dims.size - 1].toInt()
        val mapSize = height * width
        if (height <= 0 || width <= 0 || output.size < mapSize) throw IllegalStateException("خريطة الكشف فارغة")
        val offset = output.size - mapSize
        val boxes = connectedComponents(output, offset, width, height, 0.22f)
        val mappedBoxes = boxes.map { box ->
          val x0 = box.x * detectionSize / width
          val y0 = box.y * detectionSize / height
          val x1 = (box.x + box.width) * detectionSize / width
          val y1 = (box.y + box.height) * detectionSize / height
          Box(
            ((x0 - letterboxed.offsetX) / letterboxed.scale).coerceIn(0f, source.width.toFloat()),
            ((y0 - letterboxed.offsetY) / letterboxed.scale).coerceIn(0f, source.height.toFloat()),
            ((x1 - x0) / letterboxed.scale).coerceIn(1f, source.width.toFloat()),
            ((y1 - y0) / letterboxed.scale).coerceIn(1f, source.height.toFloat()),
          )
        }
        return mergeWordBoxes(mappedBoxes)
      }
    }
  }

  private fun recognizeCrop(
    environment: OrtEnvironment,
    session: OrtSession,
    source: Bitmap,
    box: Box,
    dictionary: List<String>,
  ): String {
    val left = box.x.roundToInt().coerceIn(0, source.width - 1)
    val top = box.y.roundToInt().coerceIn(0, source.height - 1)
    val right = ceil((box.x + box.width).toDouble()).toInt().coerceIn(left + 1, source.width)
    val bottom = ceil((box.y + box.height).toDouble()).toInt().coerceIn(top + 1, source.height)
    val crop = Bitmap.createBitmap(source, left, top, right - left, bottom - top)
    val enhanced = isolateText(crop)
    crop.recycle()
    val targetHeight = 48
    val naturalWidth = (enhanced.width * targetHeight.toDouble() / enhanced.height).roundToInt()
    val targetWidth = max(16, min(640, (naturalWidth / 16.0).roundToInt() * 16))
    val resized = Bitmap.createScaledBitmap(enhanced, targetWidth, targetHeight, true)
    if (resized !== enhanced) enhanced.recycle()
    val inputData = bitmapToChw(resized, targetWidth, targetHeight)
    val inputName = session.inputNames.first()
    val outputName = session.outputNames.first()
    return try {
      OnnxTensor.createTensor(environment, FloatBuffer.wrap(inputData), longArrayOf(1, 3, targetHeight.toLong(), targetWidth.toLong())).use { input ->
        session.run(mapOf(inputName to input)).use { result ->
          val rawValue = result.get(outputName).orElse(null) ?: result.firstOrNull()?.value
          val tensor = rawValue as? OnnxTensor
            ?: throw IllegalStateException("خرج النموذج ليس Tensor: ${rawValue?.javaClass?.name}")
          val output = readTensor(tensor)
          decodeCtc(output, tensor.info.shape, dictionary)
        }
      }
    } finally {
      resized.recycle()
    }
  }

  private fun isolateText(source: Bitmap): Bitmap {
    val pixels = IntArray(source.width * source.height)
    source.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
    for (index in pixels.indices) {
      val pixel = pixels[index]
      val luminance = (0.299f * Color.red(pixel) + 0.587f * Color.green(pixel) + 0.114f * Color.blue(pixel)).roundToInt()
      val value = if (luminance >= 217) 255 else (luminance * 0.72f).roundToInt().coerceIn(0, 255)
      pixels[index] = Color.rgb(value, value, value)
    }
    return Bitmap.createBitmap(pixels, source.width, source.height, Bitmap.Config.ARGB_8888)
  }

  private fun bitmapToChw(bitmap: Bitmap, width: Int, height: Int): FloatArray {
    val pixels = IntArray(width * height)
    bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
    val plane = width * height
    val data = FloatArray(plane * 3)
    for (index in 0 until plane) {
      val pixel = pixels[index]
      data[index] = ((Color.red(pixel) / 255f) - 0.5f) / 0.5f
      data[plane + index] = ((Color.green(pixel) / 255f) - 0.5f) / 0.5f
      data[plane * 2 + index] = ((Color.blue(pixel) / 255f) - 0.5f) / 0.5f
    }
    return data
  }

  private fun makeLetterbox(source: Bitmap, size: Int): Letterboxed {
    val scale = min(size.toFloat() / source.width, size.toFloat() / source.height)
    val scaledWidth = max(1, (source.width * scale).roundToInt())
    val scaledHeight = max(1, (source.height * scale).roundToInt())
    val resized = Bitmap.createScaledBitmap(source, scaledWidth, scaledHeight, true)
    val canvasBitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    Canvas(canvasBitmap).apply {
      drawColor(Color.WHITE)
      drawBitmap(resized, ((size - scaledWidth) / 2f), ((size - scaledHeight) / 2f), null)
    }
    if (resized !== source) resized.recycle()
    return Letterboxed(canvasBitmap, scale, (size - scaledWidth) / 2f, (size - scaledHeight) / 2f)
  }

  private fun readTensor(tensor: OnnxTensor): FloatArray {
    val buffer = tensor.floatBuffer
    buffer.rewind()
    val data = FloatArray(buffer.remaining())
    buffer.get(data)
    return data
  }

  private fun connectedComponents(data: FloatArray, offset: Int, width: Int, height: Int, threshold: Float): List<Box> {
    val visited = BooleanArray(width * height)
    val boxes = mutableListOf<Box>()
    val queue = ArrayDeque<Int>()
    for (start in 0 until width * height) {
      if (visited[start] || data[offset + start] < threshold) continue
      visited[start] = true
      queue.add(start)
      var minX = start % width
      var maxX = minX
      var minY = start / width
      var maxY = minY
      var area = 0
      while (queue.isNotEmpty()) {
        val current = queue.removeFirst()
        val x = current % width
        val y = current / width
        area++
        minX = min(minX, x); maxX = max(maxX, x)
        minY = min(minY, y); maxY = max(maxY, y)
        for (dy in -1..1) for (dx in -1..1) {
          if (dx == 0 && dy == 0) continue
          val nx = x + dx; val ny = y + dy
          if (nx !in 0 until width || ny !in 0 until height) continue
          val next = ny * width + nx
          if (!visited[next] && data[offset + next] >= threshold) {
            visited[next] = true
            queue.add(next)
          }
        }
      }
      if (area >= 8 && maxX - minX + 1 >= 4 && maxY - minY + 1 >= 4) {
        val expandX = (maxX - minX + 1) * 0.18f
        val expandY = (maxY - minY + 1) * 0.25f
        boxes.add(Box(minX - expandX, minY - expandY, (maxX - minX + 1) + expandX * 2, (maxY - minY + 1) + expandY * 2))
      }
    }
    return boxes
  }

  private fun mergeWordBoxes(boxes: List<Box>): List<Box> {
    val merged = boxes.toMutableList()
    var changed = true
    while (changed) {
      changed = false
      outer@ for (firstIndex in 0 until merged.size) {
        for (secondIndex in firstIndex + 1 until merged.size) {
          val first = merged[firstIndex]
          val second = merged[secondIndex]
          val verticalOverlap = max(0f, min(first.y + first.height, second.y + second.height) - max(first.y, second.y))
          val overlapRatio = verticalOverlap / min(first.height, second.height).coerceAtLeast(1f)
          val horizontalGap = if (first.x <= second.x) {
            max(0f, second.x - (first.x + first.width))
          } else {
            max(0f, first.x - (second.x + second.width))
          }
          if (overlapRatio > 0.60f && horizontalGap < 0.12f * min(first.height, second.height)) {
            val left = min(first.x, second.x)
            val top = min(first.y, second.y)
            val right = max(first.x + first.width, second.x + second.width)
            val bottom = max(first.y + first.height, second.y + second.height)
            merged[firstIndex] = Box(left, top, right - left, bottom - top)
            merged.removeAt(secondIndex)
            changed = true
            break@outer
          }
        }
      }
    }
    return merged
  }

  private fun decodeCtc(data: FloatArray, dims: LongArray, dictionary: List<String>): String {
    if (dims.size != 3) throw IllegalStateException("أبعاد خرج التعرف غير صالحة")
    val d1 = dims[1].toInt()
    val d2 = dims[2].toInt()
    val classAxisIsSecond = kotlin.math.abs(d1 - dictionary.size) <= kotlin.math.abs(d2 - dictionary.size)
    val timeSteps = if (classAxisIsSecond) d2 else d1
    val numClasses = if (classAxisIsSecond) d1 else d2
    if (numClasses <= 0 || timeSteps <= 0) throw IllegalStateException("خرج التعرف فارغ")
    val alignedDictionary = MutableList(numClasses) { "" }
    for (index in 1 until min(dictionary.size, numClasses)) alignedDictionary[index] = dictionary[index]
    if (numClasses > 1) alignedDictionary[numClasses - 1] = " "
    val text = StringBuilder()
    var previous = -1
    for (step in 0 until timeSteps) {
      var best = 0
      var score = Float.NEGATIVE_INFINITY
      for (cls in 0 until numClasses) {
        val index = if (classAxisIsSecond) cls * timeSteps + step else step * numClasses + cls
        if (index < data.size && data[index] > score) {
          score = data[index]
          best = cls
        }
      }
      if (best != 0 && best != previous) text.append(alignedDictionary.getOrElse(best) { "" })
      previous = best
    }
    val normalized = Normalizer.normalize(text.toString(), Normalizer.Form.NFKC)
    return rtlVisualToLogical(normalized)
  }

  private fun isArabicLetterOrMark(character: Char): Boolean {
    return character in '\u0600'..'\u06ff' ||
      character in '\u0750'..'\u077f' ||
      character in '\u08a0'..'\u08ff' ||
      character in '\ufb50'..'\ufdff' ||
      character in '\ufe70'..'\ufeff'
  }

  private fun rtlVisualToLogical(value: String): String {
    return value.split(" ", ignoreCase = false, limit = -1).joinToString(" ") { word ->
      reverseArabicLettersInWord(word)
    }
  }

  private fun reverseArabicLettersInWord(word: String): String {
    val output = StringBuilder(word.length)
    var index = 0
    while (index < word.length) {
      if (isNumericCharacter(word[index])) {
        val start = index
        while (index < word.length && isNumericCharacter(word[index])) index++
        output.append(word.substring(start, index))
      } else if (!isArabicLetterOrMark(word[index])) {
        output.append(word[index++])
      } else {
        val start = index
        while (index < word.length && isArabicLetterOrMark(word[index]) && !isNumericCharacter(word[index])) index++
        output.append(word.substring(start, index).reversed())
      }
    }
    return output.toString()
  }

  private fun isNumericCharacter(character: Char): Boolean {
    return character in '0'..'9' || character in '\u0660'..'\u0669' ||
      character in '\u06f0'..'\u06f9' || character == '.' || character == '٫' ||
      character == ',' || character == '،'
  }
}
