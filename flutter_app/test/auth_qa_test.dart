import 'dart:io';

import 'package:duka_ledger/main.dart';
import 'package:duka_ledger/screens/auth_screen.dart';
import 'package:duka_ledger/services/api_service.dart';
import 'package:duka_ledger/services/db_service.dart';
import 'package:duka_ledger/services/notification_center_service.dart';
import 'package:duka_ledger/services/secure_local_vault.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('remote API configuration requires HTTPS', () {
    expect(
      () => JengaApiService.instance.configure(url: 'http://api.example.com'),
      throwsArgumentError,
    );
    JengaApiService.instance.configure(url: 'https://api.example.com');
  });

  test('OTP request, resend, and verification use email-only routes', () async {
    final received = <Map<String, dynamic>>[];
    final api = JengaApiService.forTesting((uri, payload) async {
      received.add({'path': uri.path, ...payload});
      return JengaApiResponse(200, {
        'success': true,
        if (uri.path.endsWith('verify-otp')) ...{
          'verified': true,
          'verificationToken': 'one-time-verification-grant',
        },
      });
    });
    api.configure(url: 'https://jengabiz-api.mftechnologies.org');

    expect(
      (await api.requestEmailOtp(' Owner@example.com '))?['success'],
      isTrue,
    );
    expect(
      (await api.requestEmailOtp('owner@example.com'))?['success'],
      isTrue,
    );
    expect(
      await api.verifyEmailOtp('owner@example.com', '123456'),
      'one-time-verification-grant',
    );

    expect(received.map((request) => request['path']).toList(), [
      '/email-auth/request-otp',
      '/email-auth/request-otp',
      '/email-auth/verify-otp',
    ]);
    expect(received.every((request) => request.containsKey('email')), isTrue);
    expect(received.every((request) => !request.containsKey('phone')), isTrue);
    expect(received.map((request) => request['email']).toSet(),
        {'owner@example.com'});
  });

  test('account creation and sign-in use the existing secure API route',
      () async {
    final paths = <String>[];
    final api = JengaApiService.forTesting((uri, payload) async {
      paths.add(uri.path);
      if (uri.path.endsWith('/login')) {
        return const JengaApiResponse(401, {
          'success': false,
          'message': 'Email or password is incorrect.',
        });
      }
      return const JengaApiResponse(201, {'success': true});
    });
    api.configure(url: 'https://jengabiz-api.mftechnologies.org');

    final login = await api.loginAccount('Owner@example.com', 'password123');
    expect(login?.statusCode, 401);
    expect(login?.succeeded, isFalse);

    final created = await api.createAccount(
      email: 'owner@example.com',
      verificationToken: 'single-use-proof',
      name: 'Owner',
      shopName: 'Main Shop',
      phone: '',
      password: 'password123',
      items: const [],
      migrate: true,
    );
    expect(created?.succeeded, isTrue);
    expect(paths, [
      '/email-auth/login',
      '/email-auth/migrate',
    ]);
  });

  test('saved-session restoration requests the signed-in profile', () async {
    final requests = <Map<String, Object?>>[];
    final api = JengaApiService.forTestingRequests((method, uri, _) async {
      requests.add({'method': method, 'path': uri.path});
      return const JengaApiResponse(200, {'success': true, 'user': {}});
    });
    api.configure(url: 'https://jengabiz-api.mftechnologies.org');

    expect((await api.fetchAccountProfile())?.succeeded, isTrue);
    expect(requests, [
      {
        'method': 'GET',
        'path': '/email-auth/me',
      },
    ]);
  });

  test(
      'password sign-in stores only a salted hash and rejects a wrong password',
      () async {
    SharedPreferences.setMockInitialValues({});
    final tempDir = Directory.systemTemp.createTempSync('jengabiz_auth_qa_');
    addTearDown(() {
      try {
        if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
      } catch (_) {}
    });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) async => tempDir.path,
    );
    final db = JengaDB.instance;
    db.users = [];
    db.currentUser = null;
    db.items = [];
    db.inventoryOwnerId = null;

    final user = await db.createAccount(
      name: 'QA User',
      shopName: 'QA Shop',
      phone: '+254700000000',
      email: 'qa@example.com',
      password: 'correct horse battery',
    );

    expect(user.passwordHash, isNotNull);
    expect(user.passwordHash, isNot('correct horse battery'));
    expect(await db.login(user.email, 'incorrect password'), isFalse);
    expect(await db.login(user.email, 'correct horse battery'), isTrue);
  });

  testWidgets('sign-in offers email, password, and consent policy links',
      (tester) async {
    final db = JengaDB.instance;
    db.users = [
      JengaUser(
        id: 'qa-login',
        name: 'QA User',
        shopName: 'QA Shop',
        phone: '+254700000000',
        email: 'qa@example.com',
        createdAt: DateTime.now().toIso8601String(),
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        home: AuthScreen(onSuccess: () {}, onBack: () {}),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Email Address'), findsOneWidget);
    expect(find.text('Password'), findsOneWidget);
    expect(find.text('Terms of Use'), findsOneWidget);
    expect(find.text('Privacy Policy'), findsOneWidget);
    expect(find.text('Cookies & App Storage'), findsOneWidget);
    expect(find.text('Read:'), findsNothing);
    expect(
      find.text('Your account and stock sync securely and stay cached offline.'),
      findsNothing,
    );
    expect(find.text('Touch Sensor'), findsNothing);
    expect(find.textContaining('Musa'), findsNothing);

    await tester.tap(find.text('Terms of Use'));
    await tester.pumpAndSettle();
    expect(find.textContaining('JengaBiz is provided by MF Technologies'),
        findsOneWidget);

    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Cookies & App Storage'));
    await tester.tap(find.text('Cookies & App Storage'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Essential on-device app storage'), findsOneWidget);

    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('New Account'));
    await tester.tap(find.text('New Account'));
    await tester.pumpAndSettle();
    expect(find.text('Send me product updates, tips & offers'), findsOneWidget);
  });

  testWidgets(
      'switching an existing local profile to new account clears old details',
      (tester) async {
    JengaDB.instance.users = [
      JengaUser(
        id: 'existing-user',
        name: 'Existing User',
        shopName: 'Existing Shop',
        phone: '+254700000000',
        email: 'existing@example.com',
        createdAt: DateTime.now().toIso8601String(),
      ),
    ];
    await tester.pumpWidget(
      MaterialApp(home: AuthScreen(onSuccess: () {}, onBack: () {})),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('New Account'));
    await tester.pumpAndSettle();

    final fields = tester.widgetList<TextField>(find.byType(TextField));
    expect(fields, hasLength(6));
    expect(fields.every((field) => field.controller?.text.isEmpty ?? true),
        isTrue);
    expect(find.text('Country'), findsNothing);
    expect(find.text('County / Region'), findsNothing);
    expect(find.text('Phone Number (optional)'), findsOneWidget);
    expect(find.text('Create Account & Verify Email'), findsOneWidget);
  });

  testWidgets(
      'suspended password reset shows Get help without phone numbers or email',
      (tester) async {
    final api = JengaApiService.forTestingRequests((method, uri, payload) async {
      return const JengaApiResponse(403, {
        'success': false,
        'code': 'ACCOUNT_SUSPENDED',
        'message':
            'Password reset is unavailable for this suspended account. Contact MF Technologies support.',
        'support': {
          'name': 'MF Technologies',
          'email': 'info@mftechnologies.org',
          'phoneNumbers': ['0748329410', '0712742991'],
        },
      });
    });
    JengaDB.instance.users = [
      JengaUser(
        id: 'suspended-user',
        name: 'Suspended User',
        shopName: 'Suspended Shop',
        phone: '+254700000000',
        email: 'suspended@example.com',
        createdAt: DateTime.now().toIso8601String(),
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        home: AuthScreen(
          onSuccess: () {},
          onBack: () {},
          apiService: api,
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Forgot password?'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Send Email Code'));
    await tester.pumpAndSettle();

    expect(
      find.text(
          'Password reset is unavailable for this suspended account. Contact MF Technologies support.'),
      findsOneWidget,
    );
    expect(find.text('Get help'), findsOneWidget);
    expect(find.text('info@mftechnologies.org'), findsNothing);
    expect(find.text('0748329410'), findsNothing);
    expect(find.text('0712742991'), findsNothing);
  });

  testWidgets('password visibility toggle switches obscureText on auth screen',
      (tester) async {
    JengaDB.instance.users = [
      JengaUser(
        id: 'toggle-user',
        name: 'Toggle User',
        shopName: 'Toggle Shop',
        phone: '+254700000000',
        email: 'toggle@example.com',
        createdAt: DateTime.now().toIso8601String(),
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(home: AuthScreen(onSuccess: () {}, onBack: () {})),
    );
    await tester.pumpAndSettle();

    final toggleBtn = find.byTooltip('Show password');
    expect(toggleBtn, findsOneWidget);

    TextField passwordField() => tester.widgetList<TextField>(find.byType(TextField)).last;
    expect(passwordField().obscureText, isTrue);

    await tester.tap(toggleBtn);
    await tester.pumpAndSettle();
    expect(passwordField().obscureText, isFalse);
    expect(find.byTooltip('Hide password'), findsOneWidget);

    await tester.tap(find.byTooltip('Hide password'));
    await tester.pumpAndSettle();
    expect(passwordField().obscureText, isTrue);
  });

  group('offline sign-up and sign-in', () {
    void resetTestStorage() {
      SharedPreferences.setMockInitialValues({});
      SecureLocalVault.instance.resetForTesting();
      NotificationCenterService.instance.resetForTesting();
      final tempDir =
          Directory.systemTemp.createTempSync('jengabiz_offline_auth_');
      addTearDown(() {
        SecureLocalVault.instance.resetForTesting();
        NotificationCenterService.instance.resetForTesting();
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(
          const MethodChannel('plugins.flutter.io/path_provider'),
          null,
        );
        try {
          if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
        } catch (_) {}
      });
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(
        const MethodChannel('plugins.flutter.io/path_provider'),
        (call) async => tempDir.path,
      );
      JengaApiService.instance.authToken = null;
      JengaApiService.instance.sessionEmail = null;
      final db = JengaDB.instance;
      db.users = [];
      db.currentUser = null;
      db.items = [];
      db.inventoryOwnerId = null;
      db.shouldResumeSavedSession = false;
      db.isInitialized = false;
    }

    Future<void> pumpUntilSettledWithRealIo(WidgetTester tester) async {
      await tester.pump();
      for (var i = 0; i < 60; i++) {
        await tester.runAsync(() async {
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pump();
        if (find.byType(CircularProgressIndicator).evaluate().isEmpty &&
            find.text('Saving...').evaluate().isEmpty) {
          break;
        }
      }
      await tester.pumpAndSettle();
    }

    testWidgets(
        'offline sign-up creates local account when server is unreachable and persists session across restart',
        (tester) async {
      resetTestStorage();
      final api =
          JengaApiService.forTestingRequests((_, __, ___) async => null);
      var signedIn = false;

      await tester.pumpWidget(
        MaterialApp(
          home: AuthScreen(
            onSuccess: () => signedIn = true,
            onBack: () {},
            apiService: api,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Offline Owner');
      await tester.enterText(fields.at(1), 'Offline Duka');
      await tester.enterText(fields.at(4), 'offline@example.com');
      await tester.enterText(fields.at(5), 'secret1234');

      final termsCheckbox = find.byType(Checkbox).first;
      await tester.ensureVisible(termsCheckbox);
      await tester.tap(termsCheckbox);
      await tester.pumpAndSettle();

      final submitBtn = find.text('Create Account & Verify Email');
      await tester.ensureVisible(submitBtn);
      await tester.tap(submitBtn);
      await pumpUntilSettledWithRealIo(tester);

      expect(signedIn, isTrue);
      final created = JengaDB.instance.findUser('offline@example.com');
      expect(created, isNotNull);
      expect(
        await tester.runAsync(
          () => JengaDB.instance.isPendingOfflineSignup('offline@example.com'),
        ),
        isTrue,
      );
      expect(JengaDB.instance.shouldResumeSavedSession, isTrue);

      // Simulate cold restart while still offline (no API token saved).
      await tester.runAsync(() async {
        JengaDB.instance.users = [];
        JengaDB.instance.currentUser = null;
        JengaDB.instance.shouldResumeSavedSession = false;
        await JengaDB.instance.init();
      });

      expect(JengaDB.instance.shouldResumeSavedSession, isTrue);
      expect(JengaDB.instance.currentUser?.email, 'offline@example.com');

      // Explicit logout clears persisted offline session on next launch.
      await tester.runAsync(() async {
        await JengaDB.instance.logout();
        JengaDB.instance.users = [];
        JengaDB.instance.currentUser = null;
        JengaDB.instance.shouldResumeSavedSession = false;
        await JengaDB.instance.init();
      });
      expect(JengaDB.instance.shouldResumeSavedSession, isFalse);
    });

    testWidgets(
        'offline sign-up creates local account on HTTP 503 gateway error',
        (tester) async {
      resetTestStorage();
      final api = JengaApiService.forTestingRequests(
        (_, __, ___) async => const JengaApiResponse(503, {'success': false}),
      );
      var signedIn = false;

      await tester.pumpWidget(
        MaterialApp(
          home: AuthScreen(
            onSuccess: () => signedIn = true,
            onBack: () {},
            apiService: api,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Gateway Owner');
      await tester.enterText(fields.at(1), 'Gateway Duka');
      await tester.enterText(fields.at(4), 'gateway503@example.com');
      await tester.enterText(fields.at(5), 'secret1234');

      final termsCheckbox = find.byType(Checkbox).first;
      await tester.ensureVisible(termsCheckbox);
      await tester.tap(termsCheckbox);
      await tester.pumpAndSettle();

      final submitBtn = find.text('Create Account & Verify Email');
      await tester.ensureVisible(submitBtn);
      await tester.tap(submitBtn);
      await pumpUntilSettledWithRealIo(tester);

      expect(signedIn, isTrue);
      expect(JengaDB.instance.findUser('gateway503@example.com'), isNotNull);
    });

    testWidgets(
        'offline sign-in authenticates local password on HTTP 503 and rejects wrong password',
        (tester) async {
      resetTestStorage();
      await tester.runAsync(() async {
        await JengaDB.instance.createAccount(
          name: 'Owner 503',
          shopName: 'Duka 503',
          phone: '+254700000001',
          email: 'owner503@example.com',
          password: 'correctPassword1',
        );
        await JengaDB.instance.logout();
      });

      final api = JengaApiService.forTestingRequests(
        (_, __, ___) async =>
            const JengaApiResponse(503, {'message': 'Origin offline'}),
      );
      var signedIn = false;

      await tester.pumpWidget(
        MaterialApp(
          home: AuthScreen(
            onSuccess: () => signedIn = true,
            onBack: () {},
            apiService: api,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'owner503@example.com');
      await tester.enterText(fields.at(1), 'wrongPassword9');

      final signInBtn = find.text('Sign In').last;
      await tester.ensureVisible(signInBtn);
      await tester.tap(signInBtn);
      await pumpUntilSettledWithRealIo(tester);

      expect(signedIn, isFalse);
      expect(find.text('Email or password is incorrect.'), findsOneWidget);

      await tester.enterText(fields.at(1), 'correctPassword1');
      await tester.ensureVisible(signInBtn);
      await tester.tap(signInBtn);
      await pumpUntilSettledWithRealIo(tester);

      expect(signedIn, isTrue);
      expect(JengaDB.instance.currentUser?.email, 'owner503@example.com');
      expect(JengaDB.instance.shouldResumeSavedSession, isTrue);
    });

    testWidgets(
        'offline sign-in sets password for legacy local account when server is unreachable',
        (tester) async {
      resetTestStorage();
      JengaDB.instance.users = [
        JengaUser(
          id: 'legacy-user',
          name: 'Legacy Owner',
          shopName: 'Legacy Shop',
          phone: '+254700000002',
          email: 'legacy@example.com',
          createdAt: DateTime.now().toIso8601String(),
        ),
      ];
      final api =
          JengaApiService.forTestingRequests((_, __, ___) async => null);
      var signedIn = false;

      await tester.pumpWidget(
        MaterialApp(
          home: AuthScreen(
            onSuccess: () => signedIn = true,
            onBack: () {},
            apiService: api,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'legacy@example.com');
      await tester.enterText(fields.at(1), 'legacyPass123');

      final signInBtn = find.text('Sign In').last;
      await tester.ensureVisible(signInBtn);
      await tester.tap(signInBtn);
      await pumpUntilSettledWithRealIo(tester);

      expect(signedIn, isTrue);
      expect(
        JengaDB.instance.findUser('legacy@example.com')?.passwordHash,
        isNotNull,
      );
      expect(JengaDB.instance.shouldResumeSavedSession, isTrue);
    });

    testWidgets(
        'server returning online notifies offline user to verify email OTP and saves account and stock to server',
        (tester) async {
      resetTestStorage();
      final db = JengaDB.instance;
      await tester.runAsync(() async {
        final user = await db.createAccount(
          name: 'Reconnect Owner',
          shopName: 'Reconnect Duka',
          phone: '+254711000222',
          email: 'reconnect@example.com',
          password: 'offlinePass123',
        );
        db.setEphemeralSessionPassword('offlinePass123');
        await db.markPendingOfflineSignup(user.email);
        db.items = [
          StockItem(
            id: 'offline-item-1',
            name: 'Maize Flour 2kg',
            category: 'Food',
            price: 210,
            costPrice: 170,
            stockRemaining: 18,
            unitsSold: 4,
            sku: 'MF2',
            imageUrl: '',
            reorderLevel: 5,
          ),
        ];
        await db.saveItems();
      });

      final requests = <Map<String, dynamic>>[];
      var serverOnline = false;
      final api = JengaApiService.forTestingRequests((method, uri, payload) async {
        requests.add({'method': method, 'path': uri.path, 'payload': payload});
        if (uri.path == '/health') {
          return serverOnline
              ? const JengaApiResponse(200, {'status': 'Healthy'})
              : null;
        }
        if (uri.path == '/email-auth/request-otp') {
          return const JengaApiResponse(200, {'success': true});
        }
        if (uri.path == '/email-auth/verify-otp') {
          return const JengaApiResponse(200, {
            'success': true,
            'verified': true,
            'verificationToken': 'otp-verified-token',
          });
        }
        if (uri.path == '/email-auth/migrate') {
          return JengaApiResponse(201, {
            'success': true,
            'sessionToken': 'live-session-token',
            'syncSigningKey': 'live-sync-key',
            'user': {
              'id': 'srv-reconnect-1',
              'name': 'Reconnect Owner',
              'shopName': 'Reconnect Duka',
              'phone': '+254711000222',
              'email': 'reconnect@example.com',
              'createdAt': DateTime.now().toIso8601String(),
            },
          });
        }
        return null;
      });
      api.configure(url: 'https://jengabiz-api.mftechnologies.org');

      // While server is still offline, no verification banner or notification.
      final offlineReachable = await tester.runAsync(
        () => db.checkServerOnlineAndSync(apiService: api),
      );
      expect(offlineReachable, isFalse);
      expect(db.serverOnlineForVerification.value, isFalse);
      expect(
        NotificationCenterService.instance.notifications
            .where((n) => n.route == 'verify_email'),
        isEmpty,
      );

      // Server comes back online: notification is recorded and banner shows on HomeScreen.
      serverOnline = true;
      final onlineReachable = await tester.runAsync(
        () => db.checkServerOnlineAndSync(apiService: api),
      );
      expect(onlineReachable, isTrue);
      expect(db.serverOnlineForVerification.value, isTrue);
      final verifyNotifs = NotificationCenterService.instance.notifications
          .where((n) => n.route == 'verify_email')
          .toList();
      expect(verifyNotifs, hasLength(1));
      expect(verifyNotifs.first.title, 'Server is back online');

      // Subsequent online poll does not duplicate notification.
      await tester.runAsync(
        () => db.checkServerOnlineAndSync(apiService: api),
      );
      expect(
        NotificationCenterService.instance.notifications
            .where((n) => n.route == 'verify_email'),
        hasLength(1),
      );

      // Render Root on HomeScreen and tap the online verification banner.
      db.isInitialized = true;
      db.shouldResumeSavedSession = true;
      await tester.pumpWidget(
        MaterialApp(
          home: Root(apiService: api, updateLoader: () async => null),
        ),
      );
      await pumpUntilSettledWithRealIo(tester);

      final bannerTitle = find.text('Server is back online — Verify email');
      expect(bannerTitle, findsOneWidget);
      await tester.tap(bannerTitle);
      await pumpUntilSettledWithRealIo(tester);

      expect(find.text('Verify Email & Save Online'), findsOneWidget);
      await tester.enterText(find.byType(TextField).last, '654321');
      await tester.tap(find.text('Verify & Save'));
      await pumpUntilSettledWithRealIo(tester);

      // Verify migrate payload uploaded account and offline stock items.
      final migrateCall = requests.firstWhere(
        (r) => r['path'] == '/email-auth/migrate',
      );
      final migratePayload = migrateCall['payload'] as Map<String, dynamic>;
      expect(migrateCall['method'], 'POST');
      expect(migratePayload['email'], 'reconnect@example.com');
      expect(migratePayload['verificationToken'], 'otp-verified-token');
      expect((migratePayload['items'] as List).length, 1);
      expect(
        ((migratePayload['items'] as List).first as Map)['name'],
        'Maize Flour 2kg',
      );

      expect(
        await tester.runAsync(
          () => db.isPendingOfflineSignup('reconnect@example.com'),
        ),
        isFalse,
      );
      expect(db.needsOnlineEmailVerification.value, isFalse);
      expect(db.serverOnlineForVerification.value, isFalse);
      expect(api.authToken, 'live-session-token');
    });
  });
}
