// Village Hub WhatsApp engine — hard rules.
// AUTO_SEND is hardcoded false. Do not change without Marius's written sign-off.

export const AUTO_SEND = false;

export const WA_PHONE_E164 = "+27632603513";
export const WA_PHONE_DISPLAY = "+27 63 260 3513";
export const WA_PHONE_NUMBER_ID = "1433234323205615";
export const WA_WABA_ID = "967974709349129";
export const WA_APP_ID = "1443450127292023";
export const WA_APP_ID_FORBIDDEN = "2384609432344037";
export const REVIEW_LINK = "https://g.page/r/CZOda7c0eiF9EBM/review";
export const TIMEZONE = "Africa/Johannesburg";

export const GRAPH_MESSAGES_URL =
  `https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`;

export function assertAllowedPhoneNumberId(id: string | undefined) {
  if (!id || id !== WA_PHONE_NUMBER_ID) {
    throw new Error(
      `Refusing: only phone number ID ${WA_PHONE_NUMBER_ID} (+27 63 260 3513) is allowed`,
    );
  }
}

export function assertAllowedAppId(id: string | undefined) {
  if (id && (id === WA_APP_ID_FORBIDDEN || id !== WA_APP_ID)) {
    throw new Error(
      `Refusing: only Meta app ${WA_APP_ID} (Village Hub Messaging) is allowed; never ${WA_APP_ID_FORBIDDEN}`,
    );
  }
}

export type QueueStatus =
  | "draft"
  | "pending_approval"
  | "approved"
  | "sent"
  | "blocked"
  | "skipped";
