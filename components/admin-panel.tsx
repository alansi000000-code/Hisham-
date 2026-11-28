import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { CSV_COLUMN_LABELS } from "@/lib/notification-parser";
import type { CsvColumnKey } from "@/lib/notification-parser";
import {
  createAdminAccount,
  DEFAULT_CSV_COLUMNS,
  DEFAULT_RULES,
  hasAdminAccount,
  loadAdminSettings,
  saveAdminSettings,
  verifyAdminCredentials,
} from "@/lib/admin-settings";
import type { RuleConfig, SettingsProfile } from "@/lib/admin-settings";

const M3 = {
  primary: "#006a60",
  onPrimary: "#ffffff",
  primaryContainer: "#74f8e5",
  onPrimaryContainer: "#00201c",
  surface: "#f9f9f7",
  surfaceContainer: "#edeeec",
  surfaceContainerHigh: "#e7e8e6",
  outline: "#707975",
  onSurface: "#191c1b",
  onSurfaceVariant: "#404946",
  error: "#ba1a1a",
};

const allColumns = Object.keys(CSV_COLUMN_LABELS) as CsvColumnKey[];

type Props = {
  visible: boolean;
  onClose: () => void;
  onSettingsChanged: (settings: SettingsProfile) => void;
};

export function AdminPanel({ visible, onClose, onSettingsChanged }: Props) {
  const [hasAccount, setHasAccount] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [setup, setSetup] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [settings, setSettings] = useState<SettingsProfile>({ rules: DEFAULT_RULES, csvColumns: DEFAULT_CSV_COLUMNS });
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<"rules" | "columns">("rules");

  useEffect(() => {
    if (!visible) return;
    Promise.all([hasAdminAccount(), loadAdminSettings()]).then(([account, saved]) => {
      setHasAccount(account);
      setSettings(saved);
      setSetup(!account);
      setAuthenticated(false);
      setMessage("");
      setPassword("");
      setConfirmation("");
    });
  }, [visible]);

  const selectedColumns = useMemo(() => new Set(settings.csvColumns), [settings.csvColumns]);

  async function submitCredentials() {
    try {
      setMessage("");
      if (setup) {
        if (password !== confirmation) throw new Error("كلمتا المرور غير متطابقتين");
        await createAdminAccount(username, password);
        setHasAccount(true);
        setAuthenticated(true);
        setSetup(false);
        setMessage("تم إنشاء حساب المالك على هذا الجهاز");
        return;
      }
      const valid = await verifyAdminCredentials(username, password);
      if (!valid) throw new Error("اسم المستخدم أو كلمة المرور غير صحيحة");
      setAuthenticated(true);
      setMessage("تم فتح إعدادات المالك");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تسجيل الدخول");
    }
  }

  function updateRules(rules: RuleConfig[]) {
    const next = { ...settings, rules };
    setSettings(next);
    onSettingsChanged(next);
    void saveAdminSettings(next);
  }

  function toggleRule(id: string) {
    updateRules(settings.rules.map((rule) => rule.id === id ? { ...rule, enabled: !rule.enabled } : rule));
  }

  function updateRuleValue(id: string, value: string) {
    updateRules(settings.rules.map((rule) => rule.id === id ? { ...rule, value } : rule));
  }

  function toggleColumn(column: CsvColumnKey) {
    const nextColumns = selectedColumns.has(column)
      ? settings.csvColumns.filter((item) => item !== column)
      : [...settings.csvColumns, column];
    if (!nextColumns.length) {
      setMessage("يجب اختيار عمود واحد على الأقل");
      return;
    }
    const next = { ...settings, csvColumns: nextColumns };
    setSettings(next);
    onSettingsChanged(next);
    void saveAdminSettings(next);
  }

  function resetSettings() {
    const next = { rules: DEFAULT_RULES, csvColumns: DEFAULT_CSV_COLUMNS };
    setSettings(next);
    onSettingsChanged(next);
    void saveAdminSettings(next);
    setMessage("تمت استعادة الإعدادات الافتراضية");
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.screen}>
        <View style={styles.appBar}>
          <Pressable onPress={onClose} style={styles.iconButton}><Text style={styles.iconText}>×</Text></Pressable>
          <View style={styles.appBarCopy}><Text style={styles.overline}>مساحة محمية</Text><Text style={styles.title}>إعدادات المالك</Text></View>
          <View style={styles.lockBadge}><Text style={styles.lockText}>⌁</Text></View>
        </View>

        {!authenticated ? (
          <ScrollView contentContainerStyle={styles.authContent} keyboardShouldPersistTaps="handled">
            <View style={styles.authHero}><Text style={styles.authIcon}>⌁</Text><Text style={styles.authTitle}>{setup ? "أنشئ حساب المالك" : "دخول المالك"}</Text><Text style={styles.authHint}>{setup ? "الحساب الأول يفتح التخصيص على هذا الجهاز فقط." : "هذه المنطقة لا تظهر للمستخدم العادي."}</Text></View>
            <Text style={styles.label}>اسم المستخدم</Text>
            <TextInput value={username} onChangeText={setUsername} autoCapitalize="none" placeholder="مثال: المدير" placeholderTextColor={M3.outline} style={styles.input} textAlign="right" />
            <Text style={styles.label}>كلمة المرور</Text>
            <TextInput value={password} onChangeText={setPassword} secureTextEntry placeholder="6 أحرف على الأقل" placeholderTextColor={M3.outline} style={styles.input} textAlign="right" />
            {setup && <><Text style={styles.label}>تأكيد كلمة المرور</Text><TextInput value={confirmation} onChangeText={setConfirmation} secureTextEntry placeholder="أعد كتابة كلمة المرور" placeholderTextColor={M3.outline} style={styles.input} textAlign="right" /></>}
            {!!message && <Text style={styles.message}>{message}</Text>}
            <Pressable onPress={submitCredentials} style={({ pressed }) => [styles.filledButton, pressed && styles.pressed]}><Text style={styles.filledButtonText}>{setup ? "إنشاء وفتح الإعدادات" : "دخول آمن"}</Text></Pressable>
            {hasAccount && !setup && <Pressable onPress={() => setSetup(true)}><Text style={styles.secondaryAction}>إعادة تهيئة حساب المالك غير متاحة من هنا</Text></Pressable>}
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.headerCard}><Text style={styles.headerCardTitle}>تحكم يدوي في منطق العمل</Text><Text style={styles.headerCardHint}>التغييرات تحفظ محليًا وتطبق على المعالجة والتصدير التالي.</Text></View>
            <View style={styles.segmented}>
              <Pressable onPress={() => setTab("rules")} style={[styles.segment, tab === "rules" && styles.segmentActive]}><Text style={[styles.segmentText, tab === "rules" && styles.segmentTextActive]}>أنماط العمل (٩)</Text></Pressable>
              <Pressable onPress={() => setTab("columns")} style={[styles.segment, tab === "columns" && styles.segmentActive]}><Text style={[styles.segmentText, tab === "columns" && styles.segmentTextActive]}>أعمدة CSV</Text></Pressable>
            </View>
            {tab === "rules" ? <View style={styles.stack}>{settings.rules.map((rule) => <View key={rule.id} style={styles.ruleCard}>
              <View style={styles.ruleTop}><Pressable onPress={() => toggleRule(rule.id)} style={[styles.switch, rule.enabled && styles.switchOn]}><View style={[styles.switchThumb, rule.enabled && styles.switchThumbOn]} /></Pressable><View style={styles.ruleCopy}><Text style={styles.ruleTitle}>{rule.title}</Text><Text style={styles.ruleHint}>{rule.description}</Text></View><Text style={styles.ruleNumber}>{String(settings.rules.indexOf(rule) + 1).padStart(2, "0")}</Text></View>
              <TextInput value={rule.value} onChangeText={(value) => updateRuleValue(rule.id, value)} editable={rule.enabled} placeholder="قيمة النمط" placeholderTextColor={M3.outline} style={[styles.ruleInput, !rule.enabled && styles.disabled]} textAlign="right" />
            </View>)}</View> : <View style={styles.stack}><Text style={styles.selectionHint}>حدد الأعمدة التي سيصدرها التطبيق وبنفس ترتيب الاختيار.</Text>{allColumns.map((column) => <Pressable key={column} onPress={() => toggleColumn(column)} style={styles.columnRow}><View style={[styles.checkbox, selectedColumns.has(column) && styles.checkboxOn]}><Text style={styles.checkmark}>{selectedColumns.has(column) ? "✓" : ""}</Text></View><Text style={styles.columnText}>{CSV_COLUMN_LABELS[column]}</Text></Pressable>)}</View>}
            {!!message && <Text style={styles.message}>{message}</Text>}
            <Pressable onPress={resetSettings} style={styles.outlineButton}><Text style={styles.outlineButtonText}>استعادة الإعدادات الافتراضية</Text></Pressable>
            <Text style={styles.securityNote}>الحساب محلي على الجهاز. لا تظهر لوحة المالك أو إعدادات الأعمدة في واجهة المستخدم العادي.</Text>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: M3.surface },
  appBar: { minHeight: 88, paddingHorizontal: 20, paddingTop: 40, paddingBottom: 12, flexDirection: "row-reverse", alignItems: "center", gap: 12, borderBottomWidth: 1, borderBottomColor: M3.surfaceContainerHigh },
  appBarCopy: { flex: 1, alignItems: "flex-end" },
  overline: { color: M3.onSurfaceVariant, fontSize: 11, fontWeight: "700" },
  title: { color: M3.onSurface, fontSize: 23, fontWeight: "800", marginTop: 2 },
  lockBadge: { width: 44, height: 44, borderRadius: 14, backgroundColor: M3.primaryContainer, alignItems: "center", justifyContent: "center" },
  lockText: { color: M3.onPrimaryContainer, fontSize: 23 },
  iconButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: M3.surfaceContainer, alignItems: "center", justifyContent: "center" },
  iconText: { color: M3.onSurface, fontSize: 28, lineHeight: 30 },
  authContent: { padding: 24, gap: 10 },
  authHero: { alignItems: "center", paddingVertical: 30, gap: 8 },
  authIcon: { width: 72, height: 72, borderRadius: 24, backgroundColor: M3.primaryContainer, color: M3.onPrimaryContainer, fontSize: 36, textAlign: "center", textAlignVertical: "center", lineHeight: 70 },
  authTitle: { color: M3.onSurface, fontSize: 26, fontWeight: "800", marginTop: 8 },
  authHint: { color: M3.onSurfaceVariant, fontSize: 13, textAlign: "center", lineHeight: 20 },
  label: { color: M3.onSurfaceVariant, fontSize: 12, fontWeight: "700", textAlign: "right", marginTop: 8 },
  input: { minHeight: 54, borderRadius: 14, backgroundColor: M3.surfaceContainer, borderWidth: 1, borderColor: M3.outline, paddingHorizontal: 15, color: M3.onSurface, fontSize: 15 },
  filledButton: { minHeight: 54, borderRadius: 18, backgroundColor: M3.primary, alignItems: "center", justifyContent: "center", marginTop: 12 },
  filledButtonText: { color: M3.onPrimary, fontSize: 15, fontWeight: "800" },
  secondaryAction: { color: M3.primary, textAlign: "center", fontSize: 12, marginTop: 14 },
  message: { color: M3.error, textAlign: "right", fontSize: 12, lineHeight: 18, marginTop: 6 },
  content: { padding: 20, gap: 14 },
  headerCard: { borderRadius: 24, backgroundColor: M3.primaryContainer, padding: 18, gap: 6 },
  headerCardTitle: { color: M3.onPrimaryContainer, fontSize: 17, fontWeight: "800", textAlign: "right" },
  headerCardHint: { color: M3.onPrimaryContainer, fontSize: 12, lineHeight: 18, textAlign: "right" },
  segmented: { flexDirection: "row-reverse", backgroundColor: M3.surfaceContainer, borderRadius: 18, padding: 4, gap: 4 },
  segment: { flex: 1, minHeight: 42, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  segmentActive: { backgroundColor: M3.surface, elevation: 1 },
  segmentText: { color: M3.onSurfaceVariant, fontSize: 12, fontWeight: "700" },
  segmentTextActive: { color: M3.primary, fontWeight: "900" },
  stack: { gap: 10 },
  ruleCard: { borderRadius: 20, backgroundColor: M3.surfaceContainer, padding: 14, gap: 10 },
  ruleTop: { flexDirection: "row-reverse", alignItems: "center", gap: 10 },
  ruleCopy: { flex: 1, alignItems: "flex-end" },
  ruleTitle: { color: M3.onSurface, fontSize: 14, fontWeight: "800", textAlign: "right" },
  ruleHint: { color: M3.onSurfaceVariant, fontSize: 11, lineHeight: 17, textAlign: "right", marginTop: 2 },
  ruleNumber: { color: M3.primary, fontSize: 12, fontWeight: "900" },
  ruleInput: { minHeight: 42, borderRadius: 12, backgroundColor: M3.surface, borderWidth: 1, borderColor: M3.outline, paddingHorizontal: 12, color: M3.onSurface, fontSize: 12 },
  switch: { width: 52, height: 32, borderRadius: 18, backgroundColor: M3.outline, padding: 4, justifyContent: "center" },
  switchOn: { backgroundColor: M3.primary },
  switchThumb: { width: 24, height: 24, borderRadius: 12, backgroundColor: M3.surface, alignSelf: "flex-start" },
  switchThumbOn: { alignSelf: "flex-end", backgroundColor: M3.onPrimary },
  selectionHint: { color: M3.onSurfaceVariant, fontSize: 12, textAlign: "right", lineHeight: 18 },
  columnRow: { minHeight: 48, paddingHorizontal: 12, borderRadius: 15, backgroundColor: M3.surfaceContainer, flexDirection: "row-reverse", alignItems: "center", gap: 10 },
  columnText: { flex: 1, color: M3.onSurface, fontSize: 12, textAlign: "right" },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: M3.outline, alignItems: "center", justifyContent: "center" },
  checkboxOn: { backgroundColor: M3.primary, borderColor: M3.primary },
  checkmark: { color: M3.onPrimary, fontSize: 16, fontWeight: "900" },
  outlineButton: { minHeight: 48, borderRadius: 18, borderWidth: 1, borderColor: M3.primary, alignItems: "center", justifyContent: "center" },
  outlineButtonText: { color: M3.primary, fontSize: 13, fontWeight: "800" },
  securityNote: { color: M3.onSurfaceVariant, fontSize: 11, lineHeight: 17, textAlign: "center", marginTop: 4 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.8 },
});
