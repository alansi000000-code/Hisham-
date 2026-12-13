import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenContainer } from "@/components/screen-container";
import { AdminPanel } from "@/components/admin-panel";
import { useThemeContext } from "@/lib/theme-provider";
import {
  CSV_COLUMN_LABELS,
  parseNotification,
  toCsv,
  type CsvColumnKey,
  type ParsedNotification,
  type ReviewState,
} from "@/lib/notification-parser";
import { recognizeLocalText } from "@/lib/ocr-adapter";
import { loadAdminSettings, recordLearningCorrection, type SettingsProfile } from "@/lib/admin-settings";

type BottomTab = "workspace" | "review" | "export" | "settings";

const COLORS = {
  ink: "#191c1b",
  muted: "#404946",
  teal: "#006a60",
  tealDark: "#00201c",
  tealPale: "#74f8e5",
  canvas: "#f9f9f7",
  card: "#f1f2f0",
  line: "#bfc9c5",
  amber: "#8a5700",
  amberPale: "#ffdda6",
  red: "#ba1a1a",
  redPale: "#ffdad6",
  green: "#2e7d32",
  greenPale: "#c3e8c5",
};

function StatusPill({ state }: { state: ReviewState }) {
  const { colorScheme } = useThemeContext();
  const dark = colorScheme === "dark";
  const palette = state === "جاهز"
    ? { bg: COLORS.greenPale, color: COLORS.green }
    : state === "خطأ في القراءة"
      ? { bg: COLORS.redPale, color: COLORS.red }
      : { bg: COLORS.amberPale, color: COLORS.amber };
  return (
    <View style={[styles.statusPill, { backgroundColor: dark ? "#26332f" : palette.bg }]}>
      <View style={[styles.statusDot, { backgroundColor: palette.color }]} />
      <Text style={[styles.statusText, { color: palette.color }]}>{state}</Text>
    </View>
  );
}

function Field({
  label,
  value,
  onChangeText,
  keyboardType,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  keyboardType?: "default" | "numeric";
}) {
  const { colorScheme } = useThemeContext();
  const dark = colorScheme === "dark";
  return (
    <View style={styles.fieldWrap}>
        <Text style={[styles.fieldLabel, dark && styles.darkText]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholder="غير واضح"
        placeholderTextColor="#a4b0ad"
        style={[styles.fieldInput, dark && styles.darkInput]}
        textAlign="right"
      />
    </View>
  );
}

const OCR_DEBUG_FILE = `${FileSystem.documentDirectory}ocr_debug.txt`;

async function logOcrStep(message: string) {
  const { logStep } = await import("@/src/services/ArabicOCR");
  await logStep(message);
}

async function showOcrLog() {
  try {
    const log = await FileSystem.readAsStringAsync(OCR_DEBUG_FILE, { encoding: FileSystem.EncodingType.UTF8 });
    Alert.alert("سجل OCR", log.trim() || "السجل فارغ حاليًا");
  } catch {
    Alert.alert("سجل OCR", "لا يوجد سجل محفوظ بعد.");
  }
}

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { colorScheme, setColorScheme } = useThemeContext();
  const isDark = colorScheme === "dark";
  const themeSurface = isDark ? "#101918" : COLORS.canvas;
  const themeCard = isDark ? "#1a2422" : COLORS.card;
  const themeInk = isDark ? "#e6efec" : COLORS.ink;
  const themeMuted = isDark ? "#b8c9c4" : COLORS.muted;
  const [assets, setAssets] = useState<ImagePicker.ImagePickerAsset[]>([]);
  const [rows, setRows] = useState<ParsedNotification[]>([]);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState("جاهز لترتيب مستنداتك المالية");
  const [ocrStatus, setOcrStatus] = useState("لم تبدأ قراءة الصورة بعد");
  const [lastEngine, setLastEngine] = useState("");
  const [resultTab, setResultTab] = useState<"summary" | "qasimi" | "wallet" | "raw">("summary");
  const [resultFilter, setResultFilter] = useState<"all" | ReviewState>("all");
  const [qasimiFilter, setQasimiFilter] = useState<"all" | "مدين" | "دائن">("all");
  const [adminPanelVisible, setAdminPanelVisible] = useState(false);
  const [adminSettings, setAdminSettings] = useState<SettingsProfile>();
  const [exportColumns, setExportColumns] = useState<CsvColumnKey[]>([]);
  const [activeTab, setActiveTab] = useState<BottomTab>("workspace");

  useEffect(() => {
    loadAdminSettings().then((settings) => { setAdminSettings(settings); setExportColumns(settings.csvColumns); });
  }, []);

  const readyCount = useMemo(() => rows.filter((row) => row.reviewState === "جاهز").length, [rows]);
  const reviewCount = rows.length - readyCount;
  const visibleRows = (resultFilter === "all" ? rows : rows.filter((row) => row.reviewState === resultFilter))
    .filter((row) => qasimiFilter === "all" || row.documentType !== "مستندات شركة القاسمي" || row.noticeType.includes(qasimiFilter));
  const tabRows = resultTab === "qasimi"
    ? visibleRows.filter((row) => row.documentType === "مستندات شركة القاسمي")
    : resultTab === "wallet"
      ? visibleRows.filter((row) => row.documentType === "مستندات محفظة جيب")
      : visibleRows;
  const qasimiCount = rows.filter((row) => row.documentType === "مستندات شركة القاسمي").length;
  const walletCount = rows.filter((row) => row.documentType === "مستندات محفظة جيب").length;

  async function pickImages() {
    setNotice("اختر مستنداتك المفضلة وابدأ تجربة أكثر سلاسة");
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: true,
      selectionLimit: 0,
      quality: 1,
    });
    if (!result.canceled) {
      setAssets(result.assets);
      setRows([]);
      setNotice(`تم اختيار ${result.assets.length} ${result.assets.length === 1 ? "مستند" : "مستندات"} — جاهزة لتنظيمها بسهولة`);
    }
  }

  async function processImages() {
    if (!assets.length || processing) return;
    setProcessing(true);
    setRows([]);
    setProgress(0);
    setOcrStatus("بدء قراءة الصورة…");
    setNotice("نرتب معلوماتك بعناية…");
    const nextRows: ParsedNotification[] = [];
    let engine = "";
    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index];
      const sourceName = asset.fileName || `إشعار ${index + 1}`;
      setNotice(`نجهز لك المستند ${index + 1} من ${assets.length}: ${sourceName}`);
      try {
        await logOcrStep("IMAGE_READY");
        const onOcrStatus = (message: string) => {
          setOcrStatus(message);
        };
        const result = await recognizeLocalText(asset.uri, sourceName, onOcrStatus);
        engine = result.engine;
        nextRows.push(parseNotification(result.text, sourceName, `${Date.now()}-${index}`, adminSettings));
      } catch (error) {
        const message = error instanceof Error ? error.message : "تعذر تشغيل محرك قراءة الصورة";
        Alert.alert("تعذر قراءة الصورة", message);
        const fallback = parseNotification("", sourceName, `${Date.now()}-${index}`, adminSettings);
        fallback.statement = "تعذر تجهيز هذا المستند — يحتاج إلى لمستك الأخيرة";
        fallback.reviewState = "خطأ في القراءة";
        fallback.rawText = "تعذر تجهيز هذا المستند حاليًا. يمكنك مراجعته وإكمال بياناته بسهولة.";
        nextRows.push(fallback);
      }
      setRows([...nextRows]);
      setProgress((index + 1) / assets.length);
    }
    const qasimiRows = nextRows.filter((row) => row.documentType === "مستندات شركة القاسمي");
    const walletRows = nextRows.filter((row) => row.documentType === "مستندات محفظة جيب");
    const unknownRows = nextRows.filter((row) => row.documentType === "غير محدد");
    setResultTab(qasimiRows.length > 0 && walletRows.length === 0 ? "qasimi" : walletRows.length > 0 && qasimiRows.length === 0 ? "wallet" : "summary");
    setLastEngine("تنظيم ذكي مع خصوصية مطمئنة");
    setNotice(`اكتمل ترتيب ${nextRows.length} مستندًا${unknownRows.length ? " · بعض المستندات تحتاج لمستك الأخيرة" : " · كل شيء جاهز للمراجعة"}`);
    setProcessing(false);
  }

  async function handleProcessPress() {
    if (!assets.length || processing) return;
    try {
      await logOcrStep("BTN_CLICKED");
      await processImages();
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذر بدء قراءة الصورة";
      setProcessing(false);
      Alert.alert("تعذر بدء القراءة", message);
    }
  }

  function updateRow(id: string, field: keyof ParsedNotification, value: string) {
    setRows((current) => {
      const row = current.find((item) => item.id === id);
      if (row && adminSettings?.learning.enabled && adminSettings.learning.learnFromCorrections && row[field] !== value) {
        void recordLearningCorrection({ field: String(field), before: String(row[field] ?? ""), after: value, sourceName: row.sourceName });
      }
      return current.map((item) => item.id === id ? { ...item, [field]: value } : item);
    });
  }

  async function exportCsv() {
    if (!rows.length) {
      setNotice("أضف مستنداتك أولًا لتستفيد من تجربة الترتيب والتصدير");
      return;
    }
    try {
      const csv = toCsv(rows, exportColumns.length ? exportColumns : adminSettings?.csvColumns);
      const filename = `كشف-الإشعارات-${new Date().toISOString().slice(0, 10)}.csv`;
      if (Platform.OS === "web") {
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
        setNotice("تم تنزيل ملف CSV على الجهاز");
        return;
      }
      const fileUri = `${FileSystem.cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(fileUri, csv, {
        encoding: FileSystem.EncodingType.UTF8,
      });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/csv",
          dialogTitle: "مشاركة كشف الإشعارات",
          UTI: "public.comma-separated-values-text",
        });
        setNotice("تم فتح قائمة المشاركة — اختر البريد أو واتساب أو البلوتوث");
      } else {
        setNotice("تم إنشاء الملف، لكن المشاركة غير متاحة على هذا الجهاز");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذر إنشاء الملف";
      if (Platform.OS === "web") setNotice(message);
      else Alert.alert("تعذر التصدير", message);
    }
  }

  function clearAll() {
    setAssets([]);
    setRows([]);
    setProgress(0);
    setLastEngine("");
    setNotice("جاهز لترتيب مستنداتك المالية");
  }

  function toggleExportColumn(column: CsvColumnKey) {
    setExportColumns((current) => current.includes(column) ? current.filter((item) => item !== column) : [...current, column]);
  }

  return (
    <ScreenContainer edges={["top", "left", "right"]} containerClassName="bg-background" safeAreaClassName="bg-background">
      <KeyboardAvoidingView style={[styles.flex, isDark && styles.darkSurface]} behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={Platform.OS === "ios" ? 8 : 0}>
        {activeTab === "review" && rows.length > 0 && <View style={[styles.stickyReviewHeader, { backgroundColor: themeSurface, borderBottomColor: isDark ? "#30423e" : COLORS.line }]}>
          <View style={styles.resultsHeader}>
            <View><Text style={[styles.sectionTitle, { color: themeInk }]}>مراجعة النتائج</Text><Text style={[styles.sectionHint, { color: themeMuted }]}>{readyCount} جاهزة · {reviewCount} تحتاج انتباهاً</Text></View>
            <View style={styles.stepBadge}><Text style={styles.stepBadgeText}>02</Text></View>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {(["all", "جاهز", "مراجعة يدوية", "خطأ في القراءة"] as const).map((filter) => <Pressable key={filter} onPress={() => setResultFilter(filter)} style={[styles.filterChip, resultFilter === filter && styles.filterChipActive, isDark && styles.darkChip]}><Text style={[styles.filterChipText, resultFilter === filter && styles.filterChipTextActive, isDark && styles.darkText]}>{filter === "all" ? "الكل" : filter === "خطأ في القراءة" ? "يحتاج انتباهًا" : filter}</Text></Pressable>)}
          </ScrollView>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabsRow}>
            {([["summary", `الكل (${rows.length})`], ["qasimi", `القاسمي (${qasimiCount})`], ["wallet", `جيب (${walletCount})`], ["raw", "التفاصيل"]] as const).map(([tab, label]) => <Pressable key={tab} onPress={() => setResultTab(tab)} style={[styles.tabButton, resultTab === tab && styles.tabButtonActive]}><Text style={[styles.tabText, resultTab === tab && styles.tabTextActive]}>{label}</Text></Pressable>)}
          </ScrollView>
          {resultTab === "qasimi" && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>{(["all", "مدين", "دائن"] as const).map((filter) => <Pressable key={filter} onPress={() => setQasimiFilter(filter)} style={[styles.filterChip, qasimiFilter === filter && styles.filterChipActive, isDark && styles.darkChip]}><Text style={[styles.filterChipText, qasimiFilter === filter && styles.filterChipTextActive, isDark && styles.darkText]}>{filter === "all" ? "كل إشعارات القاسمي" : `القاسمي ${filter}`}</Text></Pressable>)}</ScrollView>}
        </View>}
        <ScrollView
          contentContainerStyle={[styles.scrollContent, { paddingBottom: 108 + insets.bottom }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {activeTab === "workspace" && <>
          <View style={styles.topLine}>
            <View style={styles.brandMark}>
              <Image source={require("../../assets/images/hisham-accounting-mark.png")} style={styles.brandMarkImage} resizeMode="contain" />
            </View>
            <View style={styles.brandCopy}>
              <Text style={[styles.brandName, { color: themeInk }]}>هيش فلو | HishFlow</Text>
              <Text style={styles.brandTagline}>للتدقيق المالي وأتمتة الأعمال</Text>
            </View>
            <View style={styles.offlineBadge}>
              <View style={styles.offlineDot} />
              <Text style={styles.offlineText}>بدون إنترنت</Text>
            </View>
            <Pressable onPress={showOcrLog} style={[styles.logButton, isDark && styles.logButtonDark]} accessibilityRole="button" accessibilityLabel="عرض سجل OCR">
              <MaterialCommunityIcons name="file-document-outline" size={15} color={isDark ? "#d8f4e9" : COLORS.tealDark} />
              <Text style={[styles.logButtonText, isDark && styles.logButtonTextDark]}>عرض السجل</Text>
            </Pressable>
            <Pressable onPress={() => setColorScheme(isDark ? "light" : "dark")} style={[styles.themeToggle, isDark && styles.themeToggleDark]} accessibilityRole="button" accessibilityLabel="تبديل الوضع الليلي">
              <MaterialCommunityIcons name={isDark ? "weather-sunny" : "moon-waning-crescent"} size={18} color={isDark ? "#ffe08a" : COLORS.tealDark} />
            </Pressable>
          </View>

          <View style={[styles.heroCard, isDark && styles.darkCard]}>
            <View style={styles.heroBackdrop} pointerEvents="none">
              <MaterialCommunityIcons name="file-document-edit-outline" size={118} color="#ccebe3" />
            </View>
            <View style={styles.heroCopy}>
              <Text style={[styles.heroTitle, isDark && styles.darkText]}>حوّل إشعاراتك إلى بيانات مالية مرتبة</Text>
              <Text style={[styles.heroSubtitle, isDark && styles.darkText]}>التقط المستند، راجع الحقول بثقة، ثم صدّر كشفك بسهولة.</Text>
            </View>
          </View>

          <View style={styles.sectionHeader}>
            <View>
              <Text style={styles.sectionTitle}>أضف المستندات</Text>
              <Text style={styles.sectionHint}>يدعم صور المستندات المالية والإلكترونية بمختلف أنواعها</Text>
            </View>
            <View style={styles.stepBadge}><Text style={styles.stepBadgeText}>01</Text></View>
          </View>

          <Pressable
            onPress={pickImages}
            disabled={processing}
            style={({ pressed }) => [styles.dropZone, isDark && styles.darkCard, pressed && styles.pressed, processing && styles.disabled]}
          >
            <View style={styles.uploadIcon}><MaterialCommunityIcons name="image-multiple-outline" size={25} color={COLORS.teal} /></View>
            <View style={styles.dropCopy}>
              <Text style={[styles.dropTitle, isDark && styles.darkText]}>{assets.length ? `${assets.length} مستندات جاهزة للمعالجة` : "اختر صور المستندات"}</Text>
              <Text style={[styles.dropHint, isDark && styles.darkText]}>حدّد صورة واحدة أو عدة صور للبدء</Text>
            </View>
            <Text style={styles.chevron}>‹</Text>
          </Pressable>

          <Text style={[styles.ocrStepText, isDark && styles.darkText]}>{ocrStatus}</Text>
          <View style={styles.actionRow}>
            <Pressable
              onPress={handleProcessPress}
              disabled={!assets.length || processing}
              style={({ pressed }) => [styles.primaryButton, (!assets.length || processing) && styles.disabled, pressed && styles.pressed]}
            >
              {processing ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.buttonIcon}>↻</Text>}
              <Text style={styles.primaryButtonText}>{processing ? "جارٍ ترتيب معلوماتك…" : "ابدأ الترتيب"}</Text>
            </Pressable>
          </View>

          <View style={[styles.statusCard, isDark && styles.darkCard]}>
            <View style={[styles.statusRing, processing && styles.statusRingActive]}>
              <Text style={styles.statusRingText}>{processing ? `${Math.round(progress * 100)}%` : rows.length ? rows.length : "—"}</Text>
            </View>
            <View style={styles.statusCopy}>
              <Text style={[styles.statusTitle, isDark && styles.darkText]}>{notice}</Text>
              <Text style={[styles.statusMeta, isDark && styles.darkText]}>
                {lastEngine || "كل ما تحتاجه لإدارة مستنداتك بثقة"}
              </Text>
            </View>
          </View>
          </>}

          {rows.length > 0 && activeTab === "review" && (
            <>
              {tabRows.map((row, index) => (
                <View key={row.id} style={[styles.resultCard, isDark && styles.darkCard]}>
                  <View style={styles.resultTopLine}>
                    <View style={styles.resultIdentity}>
                      <View style={styles.resultNumber}><Text style={styles.resultNumberText}>{String(index + 1).padStart(2, "0")}</Text></View>
                      <View>
                        <Text style={[styles.resultSource, isDark && styles.darkText]} numberOfLines={1}>{row.sourceName}</Text>
                        <Text style={[styles.resultType, isDark && styles.darkText]}>{row.documentType} · {row.kind}</Text>
                      </View>
                    </View>
                    <StatusPill state={row.reviewState} />
                  </View>
                  <View style={styles.fieldsGrid}>
                    {resultTab === "summary" && <>
                      <Field label="تصنيف المستند" value={row.documentType} onChangeText={(value) => updateRow(row.id, "documentType", value)} />
                      <Field label="حالة المراجعة" value={row.reviewState} onChangeText={(value) => updateRow(row.id, "reviewState", value as ReviewState)} />
                      <Field label="المؤسسة" value={row.institution} onChangeText={(value) => updateRow(row.id, "institution", value)} />
                    </>}
                    {resultTab === "qasimi" && row.documentType === "مستندات شركة القاسمي" && <>
                      <Field label="نوع الإشعار" value={row.noticeType} onChangeText={(value) => updateRow(row.id, "noticeType", value)} />
                      <Field label="رقم الإشعار" value={row.noticeNumber} onChangeText={(value) => updateRow(row.id, "noticeNumber", value)} />
                      <Field label="تاريخ الإشعار" value={row.noticeDate} onChangeText={(value) => updateRow(row.id, "noticeDate", value)} />
                      <Field label="السيد" value={row.qasimiPerson} onChangeText={(value) => updateRow(row.id, "qasimiPerson", value)} />
                      <Field label="رقم الحساب" value={row.accountNumber} onChangeText={(value) => updateRow(row.id, "accountNumber", value)} />
                      <Field label="عملة الحساب" value={row.qasimiAccountCurrency} onChangeText={(value) => updateRow(row.id, "qasimiAccountCurrency", value)} />
                      <Field label="مبلغ الحساب" value={row.qasimiAccountAmount} keyboardType="numeric" onChangeText={(value) => updateRow(row.id, "qasimiAccountAmount", value)} />
                      {row.noticeType.includes("مدين") && <>
                        <Field label="العمولة" value={row.qasimiCommission} keyboardType="numeric" onChangeText={(value) => updateRow(row.id, "qasimiCommission", value)} />
                        <Field label="شامل العمولة" value={row.qasimiAmountIncludingCommission} keyboardType="numeric" onChangeText={(value) => updateRow(row.id, "qasimiAmountIncludingCommission", value)} />
                        <Field label="مستلم الحوالة" value={row.qasimiDebitRecipient} onChangeText={(value) => updateRow(row.id, "qasimiDebitRecipient", value)} />
                        <Field label="مرسل الحوالة" value={row.qasimiDebitSender} onChangeText={(value) => updateRow(row.id, "qasimiDebitSender", value)} />
                        <Field label="رقم الحوالة" value={row.qasimiTransferNumber} onChangeText={(value) => updateRow(row.id, "qasimiTransferNumber", value)} />
                        <Field label="الرقم العام" value={row.qasimiGeneralNumber} onChangeText={(value) => updateRow(row.id, "qasimiGeneralNumber", value)} />
                        <Field label="البيان" value={row.qasimiDescription} onChangeText={(value) => updateRow(row.id, "qasimiDescription", value)} />
                      </>}
                      {row.noticeType.includes("دائن") && <>
                        <Field label="المرسل" value={row.qasimiCreditSender} onChangeText={(value) => updateRow(row.id, "qasimiCreditSender", value)} />
                        <Field label="رقم الحوالة" value={row.qasimiTransferNumber} onChangeText={(value) => updateRow(row.id, "qasimiTransferNumber", value)} />
                        <Field label="البيان (كلمات)" value={row.qasimiDescription} onChangeText={(value) => updateRow(row.id, "qasimiDescription", value)} />
                        <Field label="أرقام البيان" value={row.qasimiDescriptionNumbers} onChangeText={(value) => updateRow(row.id, "qasimiDescriptionNumbers", value)} />
                      </>}
                    </>}
                    {resultTab === "wallet" && row.documentType === "مستندات محفظة جيب" && <>
                      <Field label="المبلغ" value={row.walletAmount} keyboardType="numeric" onChangeText={(value) => updateRow(row.id, "walletAmount", value)} />
                      <Field label="عملة المبلغ" value={row.walletCurrency} onChangeText={(value) => updateRow(row.id, "walletCurrency", value)} />
                      <Field label="رقم مرجع العملية" value={row.reference} onChangeText={(value) => updateRow(row.id, "reference", value)} />
                      <Field label="العملية" value={row.walletOperation} onChangeText={(value) => updateRow(row.id, "walletOperation", value)} />
                      <Field label="تاريخ العملية" value={row.walletOperationDateTime} onChangeText={(value) => updateRow(row.id, "walletOperationDateTime", value)} />
                      <Field label="المستفيد" value={row.walletBeneficiary} onChangeText={(value) => updateRow(row.id, "walletBeneficiary", value)} />
                      <Field label="المودع" value={row.walletDepositor} onChangeText={(value) => updateRow(row.id, "walletDepositor", value)} />
                    <View style={styles.fieldWrapWide}><Text style={[styles.fieldLabel, isDark && styles.darkText]}>البيان</Text><TextInput value={row.walletStatement} onChangeText={(value) => updateRow(row.id, "walletStatement", value)} style={[styles.fieldInput, styles.statementInput, isDark && styles.darkInput]} multiline textAlign="right" /></View>
                    </>}
                    {resultTab === "raw" && <View style={styles.fieldWrapWide}><Text style={[styles.fieldLabel, isDark && styles.darkText]}>تفاصيل المستند</Text><TextInput value={row.rawText} onChangeText={(value) => updateRow(row.id, "rawText", value)} style={[styles.fieldInput, styles.statementInput, { minHeight: 180 }, isDark && styles.darkInput]} multiline textAlign="right" /></View>}
                  </View>
                </View>
              ))}

            </>
          )}

          {activeTab === "export" && rows.length > 0 && <View style={[styles.exportWorkspace, { backgroundColor: themeSurface }]}>
            <View style={styles.exportHeading}><View style={styles.exportHeadingIcon}><MaterialCommunityIcons name="file-table-outline" size={24} color={COLORS.teal} /></View><View style={styles.exportHeadingCopy}><Text style={[styles.sectionTitle, { color: themeInk }]}>كشفك جاهز للمشاركة</Text><Text style={[styles.sectionHint, { color: themeMuted }]}>اختر الأعمدة التي تهمك وشاهد معاينة مرتبة قبل التصدير.</Text></View></View>
            <Text style={[styles.exportSubheading, { color: themeInk }]}>الأعمدة المختارة ({exportColumns.length})</Text>
            <View style={styles.columnPicker}>{(Object.keys(CSV_COLUMN_LABELS) as CsvColumnKey[]).map((column) => <Pressable key={column} onPress={() => toggleExportColumn(column)} style={[styles.columnChip, exportColumns.includes(column) && styles.columnChipActive, isDark && styles.darkChip]}><MaterialCommunityIcons name={exportColumns.includes(column) ? "check-circle" : "circle-outline"} size={16} color={exportColumns.includes(column) ? COLORS.teal : themeMuted} /><Text style={[styles.columnChipText, { color: exportColumns.includes(column) ? COLORS.teal : themeMuted }]}>{CSV_COLUMN_LABELS[column]}</Text></Pressable>)}</View>
            <Text style={[styles.exportSubheading, { color: themeInk }]}>معاينة الورقة</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sheetViewport} contentContainerStyle={styles.sheetContent}><View style={styles.sheet}><View style={styles.sheetRow}>{exportColumns.map((column) => <View key={column} style={[styles.sheetCell, styles.sheetHeaderCell]}><Text style={styles.sheetHeaderText} numberOfLines={2}>{CSV_COLUMN_LABELS[column]}</Text></View>)}</View>{rows.slice(0, 4).map((row, index) => <View key={row.id} style={styles.sheetRow}>{exportColumns.map((column) => <View key={`${row.id}-${column}`} style={styles.sheetCell}><Text style={[styles.sheetText, { color: themeInk }]} numberOfLines={2}>{String(row[column] ?? "")}</Text></View>)}</View>)}<View style={styles.sheetFooter}><MaterialCommunityIcons name="table-check" size={17} color={COLORS.teal} /><Text style={styles.sheetFooterText}>{rows.length} مستندات جاهزة · CSV</Text></View></View></ScrollView>
            <Pressable onPress={exportCsv} style={({ pressed }) => [styles.exportButton, pressed && styles.pressed]}><MaterialCommunityIcons name="file-export-outline" size={24} color="#fff" /><View style={styles.exportCopy}><Text style={styles.exportTitle}>تصدير ومشاركة الكشف</Text><Text style={styles.exportHint}>ملف مرتب يناسب البريد وواتساب والمشاركة</Text></View><MaterialCommunityIcons name="arrow-left" size={22} color="#fff" /></Pressable>
            <Pressable onPress={clearAll} style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}><Text style={styles.clearButtonText}>مسح النتائج والبدء من جديد</Text></Pressable>
          </View>}

          {(activeTab === "review" || activeTab === "export") && !rows.length && (
            <View style={styles.noDataCard}>
              <MaterialCommunityIcons name={activeTab === "review" ? "file-search-outline" : "file-export-outline"} size={32} color={COLORS.teal} />
              <Text style={[styles.noDataTitle, { color: themeInk }]}>{activeTab === "review" ? "لا توجد بيانات للمراجعة بعد" : "لا يوجد كشف جاهز للتصدير بعد"}</Text>
              <Text style={[styles.noDataText, { color: themeMuted }]}>ابدأ من مساحة العمل، أضف مستنداتك، واستمتع بمساحة منظمة وجاهزة للمشاركة.</Text>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <View style={[styles.bottomNav, { bottom: Math.max(insets.bottom, 8) }, isDark && styles.darkCard]}>
        {([
          ["workspace", "view-dashboard-outline", "مساحة العمل"],
          ["review", "clipboard-text-search-outline", "المراجعة"],
          ["export", "file-export-outline", "التصدير"],
          ["settings", "tune-variant", "الإعدادات"],
        ] as const).map(([tab, icon, label]) => (
          <Pressable key={tab} onPress={() => { setActiveTab(tab); if (tab === "settings") setAdminPanelVisible(true); }} style={[styles.navItem, activeTab === tab && styles.navItemActive]} accessibilityRole="button" accessibilityLabel={label}>
            <MaterialCommunityIcons name={icon} size={20} color={activeTab === tab ? COLORS.teal : COLORS.muted} />
            <Text style={[styles.navLabel, activeTab === tab && styles.navLabelActive, isDark && styles.darkText]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <AdminPanel visible={adminPanelVisible} onClose={() => setAdminPanelVisible(false)} onSettingsChanged={setAdminSettings} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  darkSurface: { backgroundColor: "#101918" },
  darkCard: { backgroundColor: "#1a2422", borderColor: "#30423e" },
  darkInput: { backgroundColor: "#1d2927", borderColor: "#52645f", color: "#e6efec" },
  darkText: { color: "#e6efec", fontFamily: "sans-serif" },
  darkChip: { backgroundColor: "#1a2422", borderColor: "#52645f" },
  scrollContent: { paddingHorizontal: 20, paddingBottom: 118, gap: 18 },
  topLine: { flexDirection: "row-reverse", alignItems: "center", marginTop: 8, gap: 10 },
  themeToggle: { width: 34, height: 34, borderRadius: 17, backgroundColor: "#d9eee7", alignItems: "center", justifyContent: "center" },
  themeToggleDark: { backgroundColor: "#273733" },
  brandMark: { width: 42, height: 42, borderRadius: 14, backgroundColor: COLORS.tealDark, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  brandMarkImage: { width: 36, height: 36 },
  brandCopy: { flex: 1, alignItems: "flex-end" },
  eyebrow: { color: COLORS.muted, fontSize: 11, fontWeight: "700", letterSpacing: 0.2 },
  brandName: { color: COLORS.ink, fontSize: 18, fontWeight: "800", fontFamily: "sans-serif", marginTop: 1 },
  brandTagline: { color: COLORS.teal, fontSize: 10, fontWeight: "700", marginTop: 1 },
  offlineBadge: { flexDirection: "row-reverse", alignItems: "center", gap: 5, backgroundColor: COLORS.tealPale, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 999 },
  offlineDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.teal },
  offlineText: { color: COLORS.tealDark, fontSize: 10, fontWeight: "800" },
  logButton: { flexDirection: "row-reverse", alignItems: "center", gap: 4, backgroundColor: "#e4f1ec", paddingHorizontal: 8, paddingVertical: 7, borderRadius: 999 },
  logButtonDark: { backgroundColor: "#273733" },
  logButtonText: { color: COLORS.tealDark, fontSize: 10, fontWeight: "800" },
  logButtonTextDark: { color: "#d8f4e9" },
  heroCard: { minHeight: 142, overflow: "hidden", backgroundColor: "#e8f5f0", borderRadius: 24, padding: 22, justifyContent: "center", shadowColor: "#6b9489", shadowOpacity: 0.1, shadowRadius: 14, shadowOffset: { width: 0, height: 7 }, elevation: 2 },
  heroBackdrop: { position: "absolute", left: -8, bottom: -24, opacity: 0.78, transform: [{ rotate: "-8deg" }] },
  heroCopy: { zIndex: 1, maxWidth: "82%", alignSelf: "flex-end", alignItems: "flex-end" },
  heroTitle: { color: COLORS.tealDark, fontSize: 19, fontWeight: "900", fontFamily: "sans-serif", textAlign: "right", lineHeight: 28 },
  heroSubtitle: { color: "#35665d", fontSize: 12, fontWeight: "500", fontFamily: "sans-serif", lineHeight: 20, marginTop: 6, textAlign: "right" },
  sectionHeader: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  sectionHeaderCompact: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  sectionTitle: { color: COLORS.ink, fontSize: 17, fontWeight: "800", fontFamily: "sans-serif", textAlign: "right" },
  sectionHint: { color: COLORS.muted, fontSize: 11, fontWeight: "500", fontFamily: "sans-serif", marginTop: 3, textAlign: "right" },
  stepBadge: { width: 34, height: 34, borderRadius: 12, backgroundColor: "#e8eee9", alignItems: "center", justifyContent: "center" },
  stepBadgeText: { color: COLORS.tealDark, fontSize: 12, fontWeight: "900" },
  dropZone: { minHeight: 92, borderRadius: 19, borderWidth: 1.5, borderColor: "#b9d6cd", borderStyle: "dashed", backgroundColor: "#fbfffc", padding: 16, flexDirection: "row-reverse", alignItems: "center", gap: 12 },
  uploadIcon: { width: 47, height: 47, borderRadius: 16, backgroundColor: "#dff3ec", alignItems: "center", justifyContent: "center" },
  dropCopy: { flex: 1, alignItems: "flex-end" },
  dropTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800", fontFamily: "sans-serif", textAlign: "right" },
  dropHint: { color: COLORS.muted, fontSize: 11, fontWeight: "500", fontFamily: "sans-serif", marginTop: 4, textAlign: "right" },
  chevron: { color: COLORS.teal, fontSize: 29, fontWeight: "200", transform: [{ rotate: "180deg" }] },
  ocrStepText: { color: COLORS.tealDark, fontSize: 12, fontWeight: "800", textAlign: "right", minHeight: 20, paddingHorizontal: 4 },
  actionRow: { flexDirection: "row-reverse", gap: 10 },
  primaryButton: { flex: 1, minHeight: 50, borderRadius: 16, backgroundColor: COLORS.teal, flexDirection: "row-reverse", alignItems: "center", justifyContent: "center", gap: 8 },
  primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "800" },
  buttonIcon: { color: "#d8f4e9", fontSize: 21 },
  secondaryButton: { minHeight: 50, paddingHorizontal: 16, borderRadius: 16, backgroundColor: "#edf1ed", alignItems: "center", justifyContent: "center" },
  secondaryButtonText: { color: COLORS.tealDark, fontSize: 13, fontWeight: "800" },
  statusCard: { minHeight: 76, padding: 13, borderRadius: 18, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.line, flexDirection: "row-reverse", alignItems: "center", gap: 12 },
  statusRing: { width: 49, height: 49, borderRadius: 25, backgroundColor: "#f2f5f1", alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#d8e3dc" },
  statusRingActive: { borderColor: COLORS.teal, backgroundColor: COLORS.tealPale },
  statusRingText: { color: COLORS.tealDark, fontSize: 14, fontWeight: "900" },
  statusCopy: { flex: 1, alignItems: "flex-end" },
  statusTitle: { color: COLORS.ink, fontSize: 13, fontWeight: "800", fontFamily: "sans-serif", textAlign: "right" },
  statusMeta: { color: COLORS.muted, fontSize: 10, fontWeight: "500", fontFamily: "sans-serif", marginTop: 4, textAlign: "right" },
  resultsHeader: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginTop: 6 },
  stickyReviewHeader: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 6, borderBottomWidth: 1, zIndex: 10, elevation: 4 },
  filterRow: { flexDirection: "row-reverse", flexWrap: "wrap", gap: 7, marginTop: -8 },
  filterChip: { borderRadius: 999, borderWidth: 1, borderColor: COLORS.line, backgroundColor: COLORS.card, paddingHorizontal: 10, paddingVertical: 7 },
  filterChipActive: { backgroundColor: COLORS.tealPale, borderColor: "#a9d5c7" },
  filterChipText: { color: COLORS.muted, fontSize: 10, fontWeight: "700" },
  filterChipTextActive: { color: COLORS.tealDark },
  tabsRow: { flexDirection: "row-reverse", borderBottomWidth: 1, borderBottomColor: COLORS.line, gap: 5 },
  tabButton: { paddingHorizontal: 11, paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: "transparent" },
  tabButtonActive: { borderBottomColor: COLORS.teal },
  tabText: { color: COLORS.muted, fontSize: 11, fontWeight: "700" },
  tabTextActive: { color: COLORS.tealDark },
  resultCard: { borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.line, padding: 14, gap: 13 },
  resultTopLine: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between" },
  resultIdentity: { flexDirection: "row-reverse", alignItems: "center", gap: 9, flex: 1 },
  resultNumber: { width: 34, height: 34, borderRadius: 12, backgroundColor: COLORS.tealPale, alignItems: "center", justifyContent: "center" },
  resultNumberText: { color: COLORS.tealDark, fontSize: 11, fontWeight: "900" },
  resultSource: { color: COLORS.ink, fontSize: 13, fontWeight: "800", fontFamily: "sans-serif", maxWidth: 150, textAlign: "right" },
  resultType: { color: COLORS.muted, fontSize: 11, fontWeight: "500", fontFamily: "sans-serif", marginTop: 2, textAlign: "right" },
  statusPill: { flexDirection: "row-reverse", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 999 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 10, fontWeight: "800" },
  fieldsGrid: { gap: 10 },
  fieldWrap: { flexDirection: "row-reverse", alignItems: "center", gap: 8 },
  fieldWrapWide: { gap: 5 },
  fieldLabel: { minWidth: 81, color: COLORS.muted, fontSize: 11, fontWeight: "700", fontFamily: "sans-serif", textAlign: "right" },
  fieldInput: { flex: 1, minHeight: 39, borderWidth: 1, borderColor: COLORS.line, borderRadius: 11, paddingHorizontal: 10, paddingVertical: 7, color: COLORS.ink, fontSize: 12, fontWeight: "500", fontFamily: "sans-serif", backgroundColor: "#fbfcfa" },
  statementInput: { minHeight: 55, width: "100%" },
  exportSection: { marginTop: 5, gap: 10 },
  exportWorkspace: { marginTop: 4, gap: 14, paddingBottom: 18 },
  exportHeading: { flexDirection: "row-reverse", alignItems: "center", gap: 10 },
  exportHeadingIcon: { width: 48, height: 48, borderRadius: 16, backgroundColor: "#d9eee7", alignItems: "center", justifyContent: "center" },
  exportHeadingCopy: { flex: 1, alignItems: "flex-end" },
  exportSubheading: { fontSize: 14, fontWeight: "900", textAlign: "right", marginTop: 2 },
  columnPicker: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  columnChip: { flexDirection: "row-reverse", alignItems: "center", gap: 5, borderRadius: 999, borderWidth: 1, borderColor: COLORS.line, backgroundColor: COLORS.card, paddingHorizontal: 10, paddingVertical: 8 },
  columnChipActive: { backgroundColor: "#d9eee7", borderColor: "#8fcdbd" },
  columnChipText: { fontSize: 10, fontWeight: "800" },
  sheetViewport: { borderRadius: 16, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#f7faf8" },
  sheetContent: { minWidth: "100%" },
  sheet: { minWidth: 680, padding: 8, gap: 1 },
  sheetRow: { flexDirection: "row-reverse", minHeight: 42 },
  sheetCell: { width: 120, minHeight: 42, paddingHorizontal: 8, paddingVertical: 7, justifyContent: "center", borderWidth: 0.5, borderColor: "#d3ded9", backgroundColor: "#ffffff" },
  sheetHeaderCell: { backgroundColor: COLORS.teal },
  sheetHeaderText: { color: "#ffffff", fontSize: 10, fontWeight: "900", textAlign: "right" },
  sheetText: { fontSize: 10, textAlign: "right" },
  sheetFooter: { flexDirection: "row-reverse", alignItems: "center", gap: 6, padding: 10, backgroundColor: "#e3f3ee" },
  sheetFooterText: { color: COLORS.tealDark, fontSize: 11, fontWeight: "800" },
  exportButton: { minHeight: 72, borderRadius: 19, backgroundColor: COLORS.teal, paddingHorizontal: 16, flexDirection: "row-reverse", alignItems: "center", gap: 12 },
  exportIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: "rgba(255,255,255,0.16)", textAlign: "center", textAlignVertical: "center", color: "#fff", fontSize: 25, lineHeight: 39 },
  exportCopy: { flex: 1, alignItems: "flex-end" },
  exportTitle: { color: "#fff", fontSize: 15, fontWeight: "800", textAlign: "right" },
  exportHint: { color: "#cce5df", fontSize: 11, marginTop: 4, textAlign: "right" },
  chevronLight: { color: "#d8f4e9", fontSize: 29, transform: [{ rotate: "180deg" }] },
  clearButton: { alignItems: "center", paddingVertical: 5 },
  clearButtonText: { color: COLORS.muted, fontSize: 11, fontWeight: "700" },
  noDataCard: { borderRadius: 20, backgroundColor: "#f0f5f0", borderWidth: 1, borderColor: "#dfebe1", padding: 24, alignItems: "center", gap: 8 },
  noDataTitle: { color: COLORS.ink, fontSize: 14, fontWeight: "800", textAlign: "center" },
  noDataText: { color: COLORS.muted, fontSize: 11, lineHeight: 18, textAlign: "center", maxWidth: 280 },
  bottomNav: { position: "absolute", left: 12, right: 12, minHeight: 64, borderRadius: 21, paddingHorizontal: 5, paddingVertical: 5, backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#d8e3de", flexDirection: "row-reverse", justifyContent: "space-around", shadowColor: COLORS.tealDark, shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 8 },
  navItem: { minWidth: 68, minHeight: 52, flex: 1, borderRadius: 16, alignItems: "center", justifyContent: "center", gap: 2 },
  navItemActive: { backgroundColor: "#e7f7f2" },
  navLabel: { color: COLORS.muted, fontSize: 9, fontWeight: "700" },
  navLabelActive: { color: COLORS.tealDark, fontWeight: "900" },
  disabled: { opacity: 0.48 },
  pressed: { opacity: 0.82, transform: [{ scale: 0.99 }] },
});
