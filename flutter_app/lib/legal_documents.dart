import 'package:flutter/material.dart';

class LegalSection {
  const LegalSection(this.heading, this.body);

  final String heading;
  final String body;
}

class LegalDocument {
  const LegalDocument({required this.title, required this.sections});

  final String title;
  final List<LegalSection> sections;
}

const jengaBizTerms = LegalDocument(
  title: 'Terms of Use',
  sections: [
    LegalSection(
      'About JengaBiz',
      'JengaBiz is provided by MF Technologies to help shopkeepers in Kenya record and review stock, sales activity, and business information. During sign-up, the required agreement records your acceptance of these Terms and the Privacy Policy. Essential on-device storage for sign-in, settings, cached records, and images is described in the Privacy Policy. JengaBiz is a recordkeeping tool, not a bank, payment service, tax adviser, accountant, or legal adviser.',
    ),
    LegalSection(
      'Your account and security',
      'Provide accurate account and shop details, verify your email address, and keep your password, device, and one-time codes private. You are responsible for activity on your account and for limiting access to your shop records. Contact MF Technologies if you believe someone has accessed your account without permission. If your account is suspended, use Get help in the app to explain why you are asking for a review. MF Technologies will review the request and contact your registered email if it qualifies for reactivation. Sending a request does not guarantee reactivation.',
    ),
    LegalSection(
      'Shop records and photos',
      'You are responsible for the accuracy of product names, categories, SKUs, quantities, costs, prices, sales, and other information you enter. You keep your rights to business information and photos you provide. You may optionally upload one profile photo (Personal photo or Shop photo) and replace or permanently remove it from Profile. You must have permission to use each photo and must not upload unlawful content or content that violates another person’s rights. You allow JengaBiz to store, back up, and display your profile and product photos only as needed to provide the service.',
    ),
    LegalSection(
      'Offline use and syncing',
      'The app caches shop data, your profile photo, and product images on your phone for faster access and supported offline work. Profile photos, product images, and supported stock changes sync when a connection returns. Keep the app and its local data intact until pending changes have synced; clearing app data or uninstalling first may permanently remove changes that exist only on that phone.',
    ),
    LegalSection(
      'Reports and business decisions',
      'Stock summaries, revenue totals, sales counts, notifications, and PDF exports use the information in your account. They help with recordkeeping but do not replace your accounting system or professional advice. You remain responsible for business, purchasing, financial, and tax decisions.',
    ),
    LegalSection(
      'Refer & Earn',
      'Refer & Earn is available in Kenya. A new account that enters a valid referral code and verifies its email can award 50 JengaBiz points when the two detected shop locations are in the same county, or 75 points when they are in different counties. Each referred account can qualify once. The app detects location; users cannot choose a county in the referral form. Points are not cash and redemption is not currently available. We may remove points linked to duplicate, fraudulent, or abusive accounts.',
    ),
    LegalSection(
      'Optional device features',
      'Fingerprint or face authentication is handled by your phone’s operating system. Location, contacts, camera, photos, and push notifications depend on device permissions and app settings. Android’s system photo picker shares only the profile or product image you choose; JengaBiz does not browse the full photo or video library. You can replace or permanently remove your profile photo from Profile at any time. Contacts access is requested only when you choose Invite a contact in Refer & Earn. You can still copy or share your referral link if you decline. You can change permissions or preferences in Android settings; related features may then be unavailable.',
    ),
    LegalSection(
      'Acceptable use and service changes',
      'Use JengaBiz only for lawful business purposes and information you are authorized to manage. Do not disrupt the service, bypass account security, misuse verification codes, or access another user’s records. We may update or discontinue parts of the service. We update the date on the website terms and provide notice in the app or website when a material change needs your attention.',
    ),
    LegalSection(
      'Ending use and support',
      'You may stop using JengaBiz at any time. Contact MF Technologies to request account closure or help with your account data. Some information may need to remain where necessary to protect the service or meet applicable obligations. Nothing in these terms limits rights that cannot be limited by law.',
    ),
    LegalSection(
      'Contact',
      'Email info@mftechnologies.org or call 0748 329 410 or 0712 742 991 for support or questions about these terms.',
    ),
  ],
);

const jengaBizPrivacy = LegalDocument(
  title: 'Privacy Policy',
  sections: [
    LegalSection(
      'Who operates JengaBiz',
      'JengaBiz is operated by MF Technologies. Contact info@mftechnologies.org or call 0748 329 410 or 0712 742 991 for privacy questions and account requests.',
    ),
    LegalSection(
      'Information we use',
      'Account details can include your name, shop name, email address, optional phone number, sign-in information, account settings, and county recorded for referral eligibility. You may optionally upload one profile photo (Personal photo or Shop photo) and replace or remove it from Profile anytime. Shop records include products, categories, SKUs or barcodes, quantities, prices, costs, sales activity, and product images. We use this information to provide the app features you request. If you ask for a suspension review, we share your explanation and account contact details with MF Technologies so the team can assess your request and contact your registered email if it qualifies for reactivation.',
    ),
    LegalSection(
      'Verification and notifications',
      'Email verification uses your email address and temporary verification information. When push notifications are enabled, limited account and device information is used to deliver stock alerts. You can turn off push alerts in your profile; Android permission settings also apply.',
    ),
    LegalSection(
      'Location and device features',
      'Location permission is optional. If allowed, the app can estimate a nearby supply hub and detect your country and county for Kenya-only referral rules. The referral service receives the detected country and county, not your GPS coordinates. Fingerprint and face checks are performed by Android; JengaBiz receives the authentication result and does not receive or store biometric templates. When you choose a profile or product photo, Android shares only that selected image with JengaBiz through its system photo picker (or camera when you take a photo); the app does not browse your photo or video library. You can replace or permanently remove your profile photo from Profile. JengaBiz does not currently use videos. Contacts permission is requested only when you choose Invite a contact. The selected contact’s display name can personalize the invite; your address book is not uploaded to JengaBiz or saved by the app.',
    ),
    LegalSection(
      'On-device storage and syncing',
      'The app keeps sign-in information, settings, shop data, your profile photo, and selected product images on your phone for faster access and supported offline work. Uploaded profile photos are stored in your JengaBiz account and TeleDrive backup storage until replaced or removed. Profile photos, product images, and supported stock changes sync when online; unsynced changes may be lost if app data is cleared, the app is removed, or the phone is lost first.',
    ),
    LegalSection(
      'Service providers',
      'MF Technologies relies on service providers for communications, hosting, notifications, and related service delivery. They receive information needed for their work and may process it in other countries depending on their operations. The JengaBiz website does not currently use advertising or analytics tools.',
    ),
    LegalSection(
      'Retention and requests',
      'Account and shop information is kept while needed to provide JengaBiz and maintain your account, or for other applicable service and legal needs. Verification codes expire after a short period and are not retained as active credentials after use or expiry. Email info@mftechnologies.org from the address linked to your account to request account closure, access, correction, or help removing information. We may verify your identity before acting.',
    ),
    LegalSection(
      'Your privacy rights',
      'You may ask how your information is used, request access, object to processing, request correction of false or misleading information, or request deletion of false or misleading information. Other rights may apply under laws that protect you. Contact MF Technologies to submit a request. In Kenya, information about data subject rights is available from the Office of the Data Protection Commissioner (ODPC).',
    ),
    LegalSection(
      'Security and updates',
      'MF Technologies uses reasonable administrative, technical, and organizational safeguards to protect information. No online service or device can be guaranteed completely secure. Keep your device protected and do not share your password or verification codes. We update this policy when our information practices change.',
    ),
  ],
);

const jengaBizCookies = LegalDocument(
  title: 'Cookies & App Storage',
  sections: [
    LegalSection(
      'Essential on-device app storage',
      'The JengaBiz Android app uses native device storage instead of browser cookies. It stores your encrypted session token, sign-in credentials, preferences, stock catalog, profile photo, and cached product thumbnails so your shop works reliably offline and launches quickly.',
    ),
    LegalSection(
      'Web portal cookies',
      'When you visit jengabiz.mftechnologies.org, the website uses a strictly necessary first-party cookie to remember your cookie banner choice. You can adjust optional Analytics or Marketing website preferences anytime from the Cookie settings link in the site footer.',
    ),
    LegalSection(
      'Product updates & follow-up marketing',
      'During sign-up or inside Profile → Preferences, you can choose whether to receive product updates, new version releases, onboarding help, and future JengaBiz offers via email or phone. Turning Product updates & marketing off stops promotional follow-up messages while keeping essential security and service notices active.',
    ),
    LegalSection(
      'Referral data & attribution',
      'When you enter a referral code or enable county detection for Refer & Earn, JengaBiz records the link between the inviting shop and new account plus the detected county to calculate referral points and prevent duplicate abuse.',
    ),
    LegalSection(
      'Clearing stored data',
      'Clearing Android app storage or uninstalling JengaBiz removes cached items, local logs, and preferences from this device. Synced shop records remain safely in your JengaBiz account until you request account closure at info@mftechnologies.org.',
    ),
    LegalSection(
      'Contact',
      'Questions about cookies, storage, or marketing preferences? Email info@mftechnologies.org or call 0748 329 410 / 0712 742 991.',
    ),
  ],
);

Future<void> showLegalDocument(BuildContext context, LegalDocument document) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: Theme.of(context).scaffoldBackgroundColor,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
    ),
    builder: (sheetContext) => FractionallySizedBox(
      heightFactor: .9,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 12, 12, 8),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    document.title,
                    style:
                        Theme.of(sheetContext).textTheme.titleLarge?.copyWith(
                              color: const Color(0xFF17162A),
                              fontWeight: FontWeight.w800,
                            ),
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
                  onPressed: () => Navigator.of(sheetContext).pop(),
                  icon: const Icon(Icons.close_rounded),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: ListView.builder(
              padding: const EdgeInsets.fromLTRB(20, 18, 20, 30),
              itemCount: document.sections.length,
              itemBuilder: (context, index) {
                final section = document.sections[index];
                return Padding(
                  padding: const EdgeInsets.only(bottom: 20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        section.heading,
                        style: const TextStyle(
                          color: Color(0xFF17162A),
                          fontSize: 14,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        section.body,
                        style: const TextStyle(
                          color: Color(0xFF777487),
                          fontSize: 12,
                          height: 1.6,
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        ],
      ),
    ),
  );
}
