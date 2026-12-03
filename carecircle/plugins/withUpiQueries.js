const { withAndroidManifest } = require('expo/config-plugins');

const UPI_SCHEMES = [
  'upi',
  'phonepe',
  'tez',
  'gpay',
  'paytmmp',
  'paytm',
  'bhim',
  'credpay',
  'amazonpay',
  'mobikwik',
  'freecharge',
  'whatsapp',
  'supermoney',
  'navi',
  'slice-upi',
];

const UPI_PACKAGES = [
  'com.phonepe.app',
  'com.phonepe.app.business',
  'com.google.android.apps.nbu.paisa.user',
  'net.one97.paytm',
  'in.org.npci.upiapp',
  'com.dreamplug.androidapp',
  'in.amazon.mShop.android.shopping',
  'com.whatsapp',
  'com.mobikwik_new',
  'com.freecharge.android',
  'money.super.payments',
  'com.naviapp',
  'com.csam.icici.bank.imobile',
  'com.sbi.lotusintouch',
  'com.axis.mobile',
  'com.snapwork.hdfc',
  'com.myairtelapp',
  'indwin.c3.shareapp',
];

/**
 * Adds Android 11+ `<queries>` entries for Indian UPI / payment apps so
 * `Linking.canOpenURL(...)` detects installed apps and `Linking.openURL(...)`
 * launches PhonePe, Google Pay, Paytm, BHIM, CRED, Amazon Pay, and all UPI apps.
 */
module.exports = function withUpiQueries(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    if (!Array.isArray(manifest.queries)) {
      manifest.queries = [];
    }
    if (manifest.queries.length === 0) {
      manifest.queries.push({});
    }
    const queryBlock = manifest.queries[0];
    const intents = Array.isArray(queryBlock.intent) ? queryBlock.intent : [];
    const packages = Array.isArray(queryBlock.package) ? queryBlock.package : [];

    const existingSchemes = new Set(
      intents
        .map((it) => it?.data?.[0]?.$?.['android:scheme'])
        .filter(Boolean)
    );
    for (const scheme of UPI_SCHEMES) {
      if (!existingSchemes.has(scheme)) {
        intents.push({
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          data: [{ $: { 'android:scheme': scheme } }],
        });
        existingSchemes.add(scheme);
      }
    }

    const existingPackages = new Set(
      packages.map((p) => p?.$?.['android:name']).filter(Boolean)
    );
    for (const pkgName of UPI_PACKAGES) {
      if (!existingPackages.has(pkgName)) {
        packages.push({ $: { 'android:name': pkgName } });
        existingPackages.add(pkgName);
      }
    }

    queryBlock.intent = intents;
    queryBlock.package = packages;
    return cfg;
  });
};
