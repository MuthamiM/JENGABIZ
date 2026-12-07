import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:duka_ledger/main.dart';
import 'package:duka_ledger/services/api_service.dart';
import 'package:duka_ledger/services/db_service.dart';
import 'package:duka_ledger/services/secure_local_vault.dart';
import 'package:duka_ledger/services/security_guard_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempDir;

  setUp(() async {
    tempDir = await Directory.systemTemp.createTemp('jengabiz_sec_test_');
    SharedPreferences.setMockInitialValues({});
    SecureLocalVault.instance.resetForTesting();
    SecurityGuardService.instance.setStatusForTesting(
      const RuntimeSecurityStatus(),
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) async => tempDir.path,
    );
  });

  tearDown(() async {
    SecurityGuardService.instance.setStatusForTesting(
      const RuntimeSecurityStatus(),
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      null,
    );
    SecureLocalVault.instance.resetForTesting();
    try {
      if (await tempDir.exists()) {
        await tempDir.delete(recursive: true);
      }
    } catch (_) {}
  });

  test('SecureLocalVault seals strings and bytes and rejects tampering',
      () async {
    const secret = '{"shop":"Mfangano Traders","balance":42500}';
    final sealed = await SecureLocalVault.instance.sealString(secret);

    expect(SecureLocalVault.isSealedString(sealed), isTrue);
    expect(sealed.contains('Mfangano'), isFalse);
    expect(await SecureLocalVault.instance.unsealString(sealed), secret);

    final prefixIndex = sealed.indexOf('v1:') + 3;
    final payloadChars = sealed.substring(prefixIndex).split('');
    payloadChars[payloadChars.length - 4] =
        payloadChars[payloadChars.length - 4] == 'A' ? 'B' : 'A';
    final tampered =
        '${sealed.substring(0, prefixIndex)}${payloadChars.join()}';
    await expectLater(
      SecureLocalVault.instance.unsealString(tampered),
      throwsA(isA<FormatException>()),
    );

    await expectLater(
      SecureLocalVault.instance.unsealString(secret),
      throwsA(isA<FormatException>()),
    );

    final rawBytes = utf8.encode('confidential stock binary payload');
    final sealedBytes = await SecureLocalVault.instance.sealBytes(rawBytes);
    expect(SecureLocalVault.isSealedBytes(sealedBytes), isTrue);
    expect(
      await SecureLocalVault.instance.unsealBytes(sealedBytes),
      equals(rawBytes),
    );

    await SecureLocalVault.instance.writeVaultString('sample.vault', secret);
    final vaultFile = File('${tempDir.path}/jengabiz_vault/sample.vault');
    expect(await vaultFile.exists(), isTrue);
    final onDisk = await vaultFile.readAsString();
    expect(SecureLocalVault.isSealedString(onDisk), isTrue);
    expect(onDisk.contains('42500'), isFalse);
    expect(
      await SecureLocalVault.instance.readVaultString('sample.vault'),
      secret,
    );
  });

  test('JengaDB persists users and stock items in sealed local storage',
      () async {
    final legacyPlainJson = File(
      '${tempDir.path}/jengabiz_inventory_usr_sec_1.json',
    );
    await legacyPlainJson.writeAsString(
      jsonEncode([
        StockItem(
          id: 'legacy-1',
          name: 'Legacy Cooking Oil',
          category: 'Food',
          price: 340,
          costPrice: 280,
          stockRemaining: 14,
          unitsSold: 6,
          sku: 'OIL-1L',
          imageUrl: '',
        ).toJson(),
      ]),
    );

    final db = JengaDB.instance;
    await db.createAccount(
      name: 'Wanjiku Kamau',
      shopName: 'Kibera Mini Mart',
      phone: '+254700112233',
      email: 'wanjiku@example.com',
      password: 'StrongPassword123',
      accountId: 'usr_sec_1',
    );
    db.items = [
      StockItem(
        id: 'sec-item-1',
        name: 'Pembe Maize Meal 2kg',
        category: 'Food',
        price: 185,
        costPrice: 155,
        stockRemaining: 24,
        unitsSold: 9,
        sku: 'PM-2KG',
        imageUrl: '',
      ),
    ];

    await db.saveItems();
    final prefs = await SharedPreferences.getInstance();
    final storedUsersRaw = prefs.getString('jengabiz_users');
    expect(storedUsersRaw, isNotNull);
    expect(SecureLocalVault.isSealedString(storedUsersRaw!), isTrue);
    expect(storedUsersRaw.contains('Wanjiku'), isFalse);

    final vaultSnapshot = File(
      '${tempDir.path}/jengabiz_vault/inventory_usr_sec_1.vault',
    );
    expect(await vaultSnapshot.exists(), isTrue);
    final rawVaultText = await vaultSnapshot.readAsString();
    expect(SecureLocalVault.isSealedString(rawVaultText), isTrue);
    expect(rawVaultText.contains('Pembe Maize Meal'), isFalse);

    db.items = [];
    await db.init();
    expect(db.items.length, 1);
    expect(db.items.first.name, 'Pembe Maize Meal 2kg');
    expect(db.currentUser?.shopName, 'Kibera Mini Mart');
  });

  test('JengaApiService builds deterministic HMAC-SHA256 sync signatures', () {
    const body = '{"items":[{"id":"1","stockRemaining":8}]}';
    final headers = JengaApiService.buildSyncSignatureHeaders(
      method: 'put',
      path: '/email-auth/stock/items',
      bodyText: body,
      signingKey: 'super-secret-sync-key',
      timestampMs: 1733000000000,
      nonce: 'fixed_nonce_abc',
    );

    final expectedDigest = sha256.convert(utf8.encode(body)).toString();
    final canonical =
        'PUT\n/email-auth/stock/items\n1733000000000\nfixed_nonce_abc\n$expectedDigest';
    final expectedSig = Hmac(sha256, utf8.encode('super-secret-sync-key'))
        .convert(utf8.encode(canonical))
        .toString();

    expect(headers['X-Jenga-Timestamp'], '1733000000000');
    expect(headers['X-Jenga-Nonce'], 'fixed_nonce_abc');
    expect(headers['X-Jenga-Signature'], expectedSig);
  });

  testWidgets('HomeScreen surfaces RASP integrity alert without blocking UI',
      (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);

    JengaDB.instance.currentUser = null;
    JengaDB.instance.items = [];

    SecurityGuardService.instance.setStatusForTesting(
      const RuntimeSecurityStatus(
        isRooted: true,
        reasons: ['su_binary'],
      ),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: HomeScreen(go: (_) {}, unread: 0),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(
      find.textContaining('Device integrity alert: rooted OS detected'),
      findsOneWidget,
    );
    expect(find.byIcon(Icons.shield_outlined), findsOneWidget);
    expect(find.text('Total Revenue'), findsOneWidget);
  });
}
