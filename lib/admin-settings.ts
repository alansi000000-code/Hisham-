import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export type RuleConfig = {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  value: string;
};

export type CsvColumnKey =
  | "documentType"
  | "institution"
  | "branch"
  | "operationType"
  | "amount"
  | "reference"
  | "noticeType"
  | "noticeDate"
  | "transferNumber"
  | "transferRecipientName"
  | "transferSenderName"
  | "amountBeforeCommission"
  | "amountAfterCommission"
  | "commission"
  | "currency"
  | "date"
  | "time"
  | "printDate"
  | "printTime"
  | "transactionNumber"
  | "accountNumber"
  | "senderName"
  | "senderPhone"
  | "senderAccount"
  | "beneficiaryName"
  | "beneficiaryPhone"
  | "beneficiaryAccount"
  | "purpose"
  | "employee"
  | "statement"
  | "rawText"
  | "walletAmount"
  | "walletCurrency"
  | "walletOperation"
  | "walletOperationDateTime"
  | "walletBeneficiary"
  | "walletDepositor"
  | "walletStatement"
  | "qasimiPerson"
  | "qasimiAccountCurrency"
  | "qasimiAccountAmount"
  | "qasimiCommission"
  | "qasimiAmountIncludingCommission"
  | "qasimiDebitRecipient"
  | "qasimiDebitSender"
  | "qasimiCreditSender"
  | "qasimiTransferNumber"
  | "qasimiGeneralNumber"
  | "qasimiDescription"
  | "qasimiDescriptionNumbers";

export type SettingsProfile = {
  rules: RuleConfig[];
  csvColumns: CsvColumnKey[];
};

export const DEFAULT_RULES: RuleConfig[] = [
  { id: "classification", title: "التصنيف الصحيح", description: "تحديد جيب أو القاسمي قبل تطبيق الحقول", enabled: true, value: "wallet:جيب|jawib|jaib|wallet;qasimi:القاسمي|moneyexchange|exchange" },
  { id: "field-isolation", title: "منع تداخل الحقول", description: "عزل حقول جيب عن حقول القاسمي", enabled: true, value: "strict" },
  { id: "direction", title: "اتجاه العملية", description: "تمييز مدين ودائن وتحديد الطرف الصحيح", enabled: true, value: "مدين|دائن" },
  { id: "qasimi-debit", title: "قواعد القاسمي المدين", description: "العمولة والمبلغ الشامل وتقسيم البيان", enabled: true, value: "debit" },
  { id: "qasimi-credit", title: "قواعد القاسمي الدائن", description: "المرسل ورقم الحوالة وكلمات البيان وأرقامه", enabled: true, value: "credit" },
  { id: "wallet-fields", title: "قواعد حقول جيب", description: "المبلغ والمرجع والمستفيد والمودع والبيان", enabled: true, value: "wallet" },
  { id: "preserve-values", title: "حفظ الأسماء والأرقام", description: "عدم قص الأسماء أو أرقام الحوالات عبر أسطر OCR", enabled: true, value: "multiline" },
  { id: "normalize-digits", title: "تطبيع الأرقام", description: "تحويل الأرقام العربية والفارسية إلى إنجليزية", enabled: true, value: "arabic-and-eastern" },
  { id: "review-state", title: "حالة المراجعة", description: "تحديد الجاهز والمراجعة اليدوية وخطأ القراءة", enabled: true, value: "reference-and-amount" },
];

export const DEFAULT_CSV_COLUMNS: CsvColumnKey[] = [
  "documentType", "institution", "branch", "operationType", "amount", "reference", "noticeType", "noticeDate", "transferNumber", "transferRecipientName", "transferSenderName", "amountBeforeCommission", "amountAfterCommission", "commission", "currency", "date", "time", "printDate", "printTime", "transactionNumber", "accountNumber", "senderName", "senderPhone", "senderAccount", "beneficiaryName", "beneficiaryPhone", "beneficiaryAccount", "purpose", "employee", "statement", "rawText", "walletAmount", "walletCurrency", "walletOperation", "walletOperationDateTime", "walletBeneficiary", "walletDepositor", "walletStatement", "qasimiPerson", "qasimiAccountCurrency", "qasimiAccountAmount", "qasimiCommission", "qasimiAmountIncludingCommission", "qasimiDebitRecipient", "qasimiDebitSender", "qasimiCreditSender", "qasimiTransferNumber", "qasimiGeneralNumber", "qasimiDescription", "qasimiDescriptionNumbers",
];

export const DEFAULT_SETTINGS: SettingsProfile = {
  rules: DEFAULT_RULES,
  csvColumns: DEFAULT_CSV_COLUMNS,
};

const SETTINGS_KEY = "hisham.admin.settings.v1";
const ADMIN_USERNAME_KEY = "hisham.admin.username.v1";
const ADMIN_PASSWORD_KEY = "hisham.admin.password.v1";

async function readSecret(key: string) {
  if (Platform.OS === "web") return window.localStorage.getItem(key);
  return SecureStore.getItemAsync(key);
}

async function writeSecret(key: string, value: string) {
  if (Platform.OS === "web") window.localStorage.setItem(key, value);
  else await SecureStore.setItemAsync(key, value);
}

export async function hasAdminAccount() {
  return Boolean(await readSecret(ADMIN_USERNAME_KEY));
}

export async function createAdminAccount(username: string, password: string) {
  const cleanUsername = username.trim();
  if (cleanUsername.length < 3) throw new Error("يجب أن يتكون اسم المستخدم من 3 أحرف على الأقل");
  if (password.length < 6) throw new Error("يجب أن تتكون كلمة المرور من 6 أحرف على الأقل");
  await writeSecret(ADMIN_USERNAME_KEY, cleanUsername);
  await writeSecret(ADMIN_PASSWORD_KEY, password);
}

export async function verifyAdminCredentials(username: string, password: string) {
  const [savedUsername, savedPassword] = await Promise.all([readSecret(ADMIN_USERNAME_KEY), readSecret(ADMIN_PASSWORD_KEY)]);
  return Boolean(savedUsername && savedPassword && savedUsername === username.trim() && savedPassword === password);
}

export async function loadAdminSettings(): Promise<SettingsProfile> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SettingsProfile>;
    return {
      rules: Array.isArray(parsed.rules) && parsed.rules.length ? parsed.rules : DEFAULT_RULES,
      csvColumns: Array.isArray(parsed.csvColumns) && parsed.csvColumns.length ? parsed.csvColumns : DEFAULT_CSV_COLUMNS,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveAdminSettings(settings: SettingsProfile) {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function ruleEnabled(settings: SettingsProfile | undefined, id: string) {
  return settings?.rules.find((rule) => rule.id === id)?.enabled ?? true;
}
