import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show ValueNotifier;
import 'package:flutter/services.dart'
    show MethodChannel, MissingPluginException, PlatformException, rootBundle;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'api_service.dart';
import 'cache_service.dart';
import 'firebase_push_service.dart';
import 'notification_center_service.dart';
import 'password_hasher.dart';
import 'profile_image_cache_service.dart';
import 'secure_local_vault.dart';
import 'stock_image_cache_service.dart';
import 'stock_notification_service.dart';

class JengaUser {
  final String id;
  final String name;
  final String shopName;
  final String phone;
  final String email;
  final String country;
  final String county;
  final String referralCode;
  final bool marketingOptIn;
  final String cookiesAcceptedAt;
  final String createdAt;
  final String? passwordSalt;
  final String? passwordHash;

  JengaUser({
    required this.id,
    required this.name,
    required this.shopName,
    required this.phone,
    required this.email,
    required this.createdAt,
    this.country = '',
    this.county = '',
    this.referralCode = '',
    this.marketingOptIn = true,
    this.cookiesAcceptedAt = '',
    this.passwordSalt,
    this.passwordHash,
  });

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'shopName': shopName,
        'phone': phone,
        'email': email,
        'country': country,
        'county': county,
        'referralCode': referralCode,
        'marketingOptIn': marketingOptIn,
        'cookiesAcceptedAt': cookiesAcceptedAt,
        'createdAt': createdAt,
        if (passwordSalt != null) 'passwordSalt': passwordSalt,
        if (passwordHash != null) 'passwordHash': passwordHash,
      };

  factory JengaUser.fromJson(Map<String, dynamic> json) => JengaUser(
        id: json['id'] as String? ?? 'usr_1',
        name: json['name'] as String? ?? 'Shop Owner',
        shopName: json['shopName'] as String? ?? 'My Duka',
        phone: json['phone'] as String? ?? '+254 700 000 000',
        email: json['email'] as String? ?? 'owner@jengabiz.com',
        country: json['country'] as String? ?? '',
        county: json['county'] as String? ?? '',
        referralCode: json['referralCode'] as String? ?? '',
        marketingOptIn: json['marketingOptIn'] is bool
            ? json['marketingOptIn'] as bool
            : true,
        cookiesAcceptedAt: json['cookiesAcceptedAt'] as String? ?? '',
        createdAt:
            json['createdAt'] as String? ?? DateTime.now().toIso8601String(),
        passwordSalt: json['passwordSalt'] as String?,
        passwordHash: json['passwordHash'] as String?,
      );
}

class StockItem {
  final String id;
  String name;
  String category;
  double price;
  double costPrice;
  int stockRemaining;
  int unitsSold;
  String sku;
  String imageUrl;
  int reorderLevel;

  StockItem({
    required this.id,
    required this.name,
    required this.category,
    required this.price,
    required this.costPrice,
    required this.stockRemaining,
    required this.unitsSold,
    required this.sku,
    required this.imageUrl,
    this.reorderLevel = 10,
  });

  bool get isOutOfStock => stockRemaining <= 0;
  bool get isLowStock => stockRemaining > 0 && stockRemaining <= reorderLevel;
  int get totalStock => stockRemaining + unitsSold;
  double get soldRatio => totalStock > 0 ? (unitsSold / totalStock) : 0.0;
  bool get isHalfSold => totalStock > 0 && unitsSold >= stockRemaining;
  int get soldPercentage => (soldRatio * 100).round();

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'category': category,
        'price': price,
        'costPrice': costPrice,
        'stockRemaining': stockRemaining,
        'unitsSold': unitsSold,
        'sku': sku,
        'imageUrl': imageUrl,
        'reorderLevel': reorderLevel,
      };

  factory StockItem.fromJson(Map<String, dynamic> json) => StockItem(
        id: json['id'] as String? ?? '',
        name: json['name'] as String? ?? 'Item',
        category: json['category'] as String? ?? 'General',
        price: (json['price'] as num?)?.toDouble() ?? 0.0,
        costPrice: (json['costPrice'] as num?)?.toDouble() ?? 0.0,
        stockRemaining: (json['stockRemaining'] as num?)?.toInt() ?? 0,
        unitsSold: (json['unitsSold'] as num?)?.toInt() ?? 0,
        sku: json['sku'] as String? ?? '',
        imageUrl: json['imageUrl'] as String? ?? '',
        reorderLevel: (json['reorderLevel'] as num?)?.toInt() ?? 10,
      );
}

class JengaDB {
  static final JengaDB instance = JengaDB._();
  static const MethodChannel _stockWidgetChannel =
      MethodChannel('com.dukaledger.duka_ledger/widget');
  static const String _localSessionActiveKey = 'jengabiz_local_session_active';
  JengaDB._();

  final FlutterSecureStorage _secureStorage = const FlutterSecureStorage();
  final Map<String, Map<String, String>> _fallbackLocalAuth = {};
  List<StockItem> items = [];
  List<JengaUser> users = [];
  JengaUser? currentUser;
  String? inventoryOwnerId;
  bool isInitialized = false;
  bool shouldResumeSavedSession = false;
  Future<bool>? _stockSyncFuture;
  Timer? _backgroundSyncTimer;
  final ValueNotifier<int> inventoryRevision = ValueNotifier<int>(0);
  final ValueNotifier<bool> hasUnsyncedStock = ValueNotifier<bool>(false);
  final ValueNotifier<bool> needsOnlineEmailVerification =
      ValueNotifier<bool>(false);
  final ValueNotifier<bool> serverOnlineForVerification =
      ValueNotifier<bool>(false);
  String? _ephemeralSessionPassword;
  String? get ephemeralSessionPassword => _ephemeralSessionPassword;
  void setEphemeralSessionPassword(String? password) =>
      _ephemeralSessionPassword = password;
  String nearestHubName = 'Industrial Area Logistics Point';
  double nearestHubDistanceKm = 4.2;
  double? latitude;
  double? longitude;

  Future<void> init() async {
    if (isInitialized) return;
    shouldResumeSavedSession = false;

    try {
      await JengaApiService.instance.restoreSession();
      unawaited(JengaCacheService.instance.init());
      final prefs = await SharedPreferences.getInstance();

      // 1. Load saved local accounts (decrypting sealed envelope or migrating legacy plaintext).
      final usersRaw = prefs.getString('jengabiz_users');
      if (usersRaw != null && usersRaw.isNotEmpty) {
        final wasPlaintext = !SecureLocalVault.isSealedString(usersRaw);
        final usersJson = await SecureLocalVault.instance.unsealString(
          usersRaw,
          allowLegacyPlaintext: true,
        );
        final List list = jsonDecode(usersJson);
        final rawUsers = list.map((e) => JengaUser.fromJson(e)).toList();
        final migratedPasswords = rawUsers.any(
          (u) => u.passwordSalt != null || u.passwordHash != null,
        );
        users = await Future.wait(
          rawUsers.map(_hydrateLocalPasswordCredential),
        );
        if (migratedPasswords || wasPlaintext) {
          await _persistUsersList(prefs);
        }
      }

      final localSessionActive = prefs.getBool(_localSessionActiveKey) ?? false;
      if (users.isNotEmpty) {
        final currentUserId = prefs.getString('current_user_id');
        if (currentUserId != null) {
          final match = users.where((u) => u.id == currentUserId);
          currentUser = match.isNotEmpty ? match.first : users.first;
        } else if (localSessionActive) {
          currentUser = users.first;
        }
      }

      final api = JengaApiService.instance;
      final sessionEmail = api.sessionEmail?.trim().toLowerCase();
      if (api.authToken != null &&
          sessionEmail != null &&
          sessionEmail.isNotEmpty) {
        shouldResumeSavedSession = true;
        final savedAccount = findUser(sessionEmail);
        if (savedAccount != null) {
          currentUser = savedAccount;
        }
      } else if (localSessionActive && currentUser != null) {
        shouldResumeSavedSession = true;
      }

      if (api.authToken == null && currentUser != null) {
        needsOnlineEmailVerification.value =
            await isPendingOfflineVerification(currentUser!.email);
      } else {
        needsOnlineEmailVerification.value = false;
        serverOnlineForVerification.value = false;
      }

      final targetOwnerId =
          currentUser?.id ?? prefs.getString('jengabiz_inventory_owner_id');

      // 2. Load owner-scoped inventory directly for fast offline/online cold start.
      List<StockItem>? loadedItems;
      if (targetOwnerId != null) {
        final cacheKey = 'items:$targetOwnerId';
        final cached = await JengaCacheService.instance.get<List>(cacheKey);
        if (cached != null) {
          loadedItems = cached
              .map((e) => StockItem.fromJson(Map<String, dynamic>.from(e)))
              .toList();
        } else {
          loadedItems = await _readInventorySnapshot(targetOwnerId);
          if (loadedItems != null) {
            await JengaCacheService.instance.set(
              cacheKey,
              loadedItems.map((e) => e.toJson()).toList(),
            );
          }
        }
      }

      if (loadedItems != null) {
        items = loadedItems;
        inventoryOwnerId = targetOwnerId;
      } else {
        String? guestVaultJson;
        try {
          guestVaultJson = await SecureLocalVault.instance
              .readVaultString('inventory_guest.vault');
        } catch (_) {
          guestVaultJson = null;
        }
        final dir = await getApplicationDocumentsDirectory();
        final legacyFile = File('${dir.path}/jengabiz_inventory.json');
        if (guestVaultJson != null) {
          final List list = jsonDecode(guestVaultJson);
          items = list.map((e) => StockItem.fromJson(e)).toList();
          inventoryOwnerId = prefs.getString('jengabiz_inventory_owner_id');
        } else if (await legacyFile.exists()) {
          final List list = jsonDecode(await legacyFile.readAsString());
          items = list.map((e) => StockItem.fromJson(e)).toList();
          inventoryOwnerId = prefs.getString('jengabiz_inventory_owner_id');
          await SecureLocalVault.instance.writeVaultString(
            'inventory_guest.vault',
            jsonEncode(items.map((e) => e.toJson()).toList()),
          );
          try {
            await legacyFile.delete();
          } catch (_) {}
        } else if (currentUser == null) {
          final assetJson = await rootBundle.loadString('assets/items_db.json');
          final List list = jsonDecode(assetJson);
          items = list.map((e) => StockItem.fromJson(e)).toList();
          await SecureLocalVault.instance.writeVaultString(
            'inventory_guest.vault',
            jsonEncode(items.map((e) => e.toJson()).toList()),
          );
        } else {
          items = <StockItem>[];
          inventoryOwnerId = currentUser!.id;
        }
      }

      if (currentUser != null && inventoryOwnerId != currentUser!.id) {
        final savedItems = await _readInventorySnapshot(currentUser!.id);
        items = savedItems ?? <StockItem>[];
        inventoryOwnerId = currentUser!.id;
        await _persistItemsLocally();
      } else if (currentUser != null) {
        inventoryOwnerId = currentUser!.id;
        await prefs.setString('jengabiz_inventory_owner_id', currentUser!.id);
      }
      if (currentUser != null) {
        hasUnsyncedStock.value =
            prefs.getBool(_stockSyncKey(currentUser!.id)) ?? false;
        unawaited(ProfileImageCacheService.instance
            .read(currentUser!.id)
            .catchError((_) => null));
      }
    } catch (e) {
      try {
        final assetJson = await rootBundle.loadString('assets/items_db.json');
        final List list = jsonDecode(assetJson);
        items = list.map((e) => StockItem.fromJson(e)).toList();
      } catch (_) {}
    }

    unawaited(_refreshStockWidget());
    prefetchStockImages();
    await NotificationCenterService.instance
        .setAccountScope(currentUser?.email ?? currentUser?.id);
    inventoryRevision.value++;
    isInitialized = true;
  }

  /// Refresh an existing sign-in after the local app has already opened.
  /// Network failures keep the saved session; only an explicit 401 revokes it.
  Future<bool> refreshSavedSession({JengaApiService? apiService}) async {
    if (!isInitialized) await init();
    final api = apiService ?? JengaApiService.instance;
    if (api.authToken == null ||
        api.sessionEmail == null ||
        api.sessionEmail!.trim().isEmpty) {
      final prefs = await SharedPreferences.getInstance();
      final localSessionActive = prefs.getBool(_localSessionActiveKey) ?? false;
      if (localSessionActive && currentUser != null) {
        shouldResumeSavedSession = true;
        unawaited(checkServerOnlineAndSync(apiService: api));
        return true;
      }
      shouldResumeSavedSession = false;
      return false;
    }
    shouldResumeSavedSession = true;
    try {
      await _resumeSavedSession();
    } catch (_) {
      // Keep the local profile and token when the server cannot be reached.
    }
    return shouldResumeSavedSession;
  }

  Future<bool> saveItems({bool waitForSync = false}) async {
    try {
      await _persistItemsLocally();
      inventoryRevision.value++;
    } catch (_) {
      return false;
    }

    final owner = currentUser?.id;
    if (owner != null) {
      final api = JengaApiService.instance;
      final syncKey = _stockSyncKey(owner);
      try {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setBool(syncKey, true);
        hasUnsyncedStock.value = true;
        if (api.authToken == null ||
            api.sessionEmail != currentUser?.email.toLowerCase()) {
          return true;
        }
        if (waitForSync) {
          await syncStockWithServer();
        } else {
          _scheduleBackgroundStockSync();
        }
      } catch (_) {}
    }
    return true;
  }

  void _scheduleBackgroundStockSync() {
    _backgroundSyncTimer?.cancel();
    _backgroundSyncTimer = Timer(const Duration(milliseconds: 250), () {
      _backgroundSyncTimer = null;
      unawaited(syncStockWithServer().catchError((_) => false));
    });
  }

  Future<bool> _replaceAccountStock(
    JengaApiService api, {
    String? sourceDeviceToken,
  }) async {
    final pendingImageItems = items
        .where((item) => item.imageUrl.startsWith('data:image/'))
        .toList(growable: false);
    if (pendingImageItems.isEmpty) {
      return api.replaceAccountStock(
        items.map((item) => item.toJson()).toList(),
        sourceDeviceToken: sourceDeviceToken,
      );
    }

    List<Map<String, dynamic>> stockPayload(
            {required bool omitPendingImages}) =>
        items.map((item) {
          final json = item.toJson();
          if (omitPendingImages && item.imageUrl.startsWith('data:image/')) {
            json['imageUrl'] = '';
          }
          return json;
        }).toList();

    final metadataSaved = await api.replaceAccountStock(
      stockPayload(omitPendingImages: true),
      sourceDeviceToken: sourceDeviceToken,
    );
    if (!metadataSaved) return false;

    var allImagesUploaded = true;
    for (final item in pendingImageItems) {
      final match = RegExp(
        r'^data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$',
      ).firstMatch(item.imageUrl);
      if (match == null) {
        allImagesUploaded = false;
        continue;
      }
      try {
        final imageData = base64Decode(match.group(2)!);
        if (imageData.isEmpty || imageData.length > 1024 * 1024) {
          allImagesUploaded = false;
          continue;
        }
        final remoteImageUrl = await api.uploadStockImage(
          itemId: item.id,
          mimeType: match.group(1)!,
          imageData: imageData,
        );
        if (remoteImageUrl == null) {
          allImagesUploaded = false;
          continue;
        }
        final ownerId = currentUser?.id;
        if (ownerId != null) {
          await StockImageCacheService.instance.saveImage(
            ownerId,
            item.id,
            imageData,
          );
        }
        item.imageUrl = remoteImageUrl;
        await _persistItemsLocally();
      } catch (_) {
        allImagesUploaded = false;
      }
    }

    final metadataWithUploadedImages = await api.replaceAccountStock(
      stockPayload(omitPendingImages: true),
      sourceDeviceToken: sourceDeviceToken,
    );
    return allImagesUploaded && metadataWithUploadedImages;
  }

  Future<void> _persistItemsLocally() async {
    final jsonList = items.map((item) => item.toJson()).toList();
    final ownerId = inventoryOwnerId ?? currentUser?.id;
    if (ownerId != null && currentUser != null && ownerId != currentUser!.id) {
      await _saveInventorySnapshot(ownerId, items);
      return;
    }
    if (ownerId != null) {
      inventoryOwnerId = ownerId;
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('jengabiz_inventory_owner_id', ownerId);
      await JengaCacheService.instance.set('items:$ownerId', jsonList);
      await _saveInventorySnapshot(ownerId, items);
    } else {
      await JengaCacheService.instance.set('items:all', jsonList);
      await SecureLocalVault.instance.writeVaultString(
        'inventory_guest.vault',
        jsonEncode(jsonList),
      );
      try {
        final dir = await getApplicationDocumentsDirectory();
        final legacyFile = File('${dir.path}/jengabiz_inventory.json');
        if (await legacyFile.exists()) await legacyFile.delete();
      } catch (_) {}
    }
    unawaited(_refreshStockWidget());
  }

  Future<File> _inventorySnapshotFile(String ownerId) async {
    final dir = await getApplicationDocumentsDirectory();
    final safeId = ownerId.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
    return File('${dir.path}/jengabiz_inventory_$safeId.json');
  }

  String _inventoryVaultName(String ownerId) {
    final safeId = ownerId.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
    return 'inventory_$safeId.vault';
  }

  Future<void> _saveInventorySnapshot(
    String ownerId,
    List<StockItem> stock,
  ) async {
    await SecureLocalVault.instance.writeVaultString(
      _inventoryVaultName(ownerId),
      jsonEncode(stock.map((item) => item.toJson()).toList()),
    );
    try {
      final legacyFile = await _inventorySnapshotFile(ownerId);
      if (await legacyFile.exists()) await legacyFile.delete();
    } catch (_) {}
  }

  Future<List<StockItem>?> _readInventorySnapshot(String ownerId) async {
    try {
      final vaultJson = await SecureLocalVault.instance.readVaultString(
        _inventoryVaultName(ownerId),
      );
      if (vaultJson != null) {
        final decoded = jsonDecode(vaultJson);
        if (decoded is! List) return null;
        return decoded
            .map((item) => StockItem.fromJson(Map<String, dynamic>.from(item)))
            .toList();
      }
    } catch (_) {
      // Fall back to server sync or legacy migration if the local vault key rotated.
    }
    final legacyFile = await _inventorySnapshotFile(ownerId);
    if (!await legacyFile.exists()) return null;
    final decoded = jsonDecode(await legacyFile.readAsString());
    if (decoded is! List) return null;
    final loaded = decoded
        .map((item) => StockItem.fromJson(Map<String, dynamic>.from(item)))
        .toList();
    await _saveInventorySnapshot(ownerId, loaded);
    return loaded;
  }

  Future<List<Map<String, dynamic>>> stockForAccount(String userId) async {
    final stock = inventoryOwnerId == userId
        ? items
        : await _readInventorySnapshot(userId) ?? <StockItem>[];
    return stock.map((item) => item.toJson()).toList();
  }

  Future<void> _activateLocalUser(JengaUser user) async {
    if (inventoryOwnerId != user.id) {
      if (inventoryOwnerId != null) {
        await _saveInventorySnapshot(inventoryOwnerId!, items);
      }
      items = await _readInventorySnapshot(user.id) ?? <StockItem>[];
      inventoryOwnerId = user.id;
    }
    currentUser = user;
    shouldResumeSavedSession = true;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('current_user_id', user.id);
    await prefs.setBool(_localSessionActiveKey, true);
    hasUnsyncedStock.value = prefs.getBool(_stockSyncKey(user.id)) ?? false;
    await _persistItemsLocally();
    prefetchStockImages();
    await NotificationCenterService.instance.setAccountScope(user.email);
    unawaited(ProfileImageCacheService.instance
        .read(user.id)
        .catchError((_) => null));
    inventoryRevision.value++;
  }

  Future<void> _resumeSavedSession() async {
    final api = JengaApiService.instance;
    final email = api.sessionEmail?.trim().toLowerCase();
    if (api.authToken == null || email == null || email.isEmpty) return;
    shouldResumeSavedSession = true;

    final cachedUser = findUser(email);
    if (cachedUser != null) {
      await _activateLocalUser(cachedUser);
    }

    final response = await api.fetchAccountProfile();
    if (response?.succeeded == true && response?.data['user'] is Map) {
      final profile = Map<String, dynamic>.from(response!.data['user'] as Map);
      currentUser = await persistAuthenticatedAccount(profile: profile);
      shouldResumeSavedSession = true;
      unawaited(syncStockWithServer().catchError((_) => false));
      unawaited(syncPendingProfileImage().catchError((_) => false));
      return;
    }

    if (response?.statusCode == 401) {
      await api.clearSession();
      currentUser = null;
      shouldResumeSavedSession = false;
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove('current_user_id');
      return;
    }

    // The saved profile remains usable offline. Keep the secure token so the
    // next connected request can refresh or reject the session.
    if (cachedUser != null) {
      currentUser = cachedUser;
      shouldResumeSavedSession = true;
    }
  }

  /// Pull a user's database inventory, or upload the local copy for a new account.
  Future<bool> syncStockWithServer() {
    final activeSync = _stockSyncFuture;
    if (activeSync != null) return activeSync;

    final sync = _performStockSync().whenComplete(() {
      _stockSyncFuture = null;
    });
    _stockSyncFuture = sync;
    return sync;
  }

  Future<bool> hasPendingStockSync() async {
    final ownerId = currentUser?.id;
    if (ownerId == null) return false;
    final prefs = await SharedPreferences.getInstance();
    final pending = prefs.getBool(_stockSyncKey(ownerId)) ?? false;
    hasUnsyncedStock.value = pending;
    return pending;
  }

  Future<bool> hasPendingProfileImageSync() async {
    final api = JengaApiService.instance;
    final ownerId =
        (currentUser?.id ?? api.sessionEmail ?? '').trim().toLowerCase();
    if (ownerId.isEmpty) return false;
    return ProfileImageCacheService.instance.hasPendingUpload(ownerId);
  }

  /// Upload any locally queued profile photo once an authenticated session is online.
  Future<bool> syncPendingProfileImage() async {
    final api = JengaApiService.instance;
    final ownerId =
        (currentUser?.id ?? api.sessionEmail ?? '').trim().toLowerCase();
    if (ownerId.isEmpty ||
        api.authToken == null ||
        api.sessionEmail != currentUser?.email.toLowerCase()) {
      return false;
    }
    try {
      final cached = await ProfileImageCacheService.instance.read(ownerId);
      if (cached == null || !cached.pendingUpload) return true;
      final bytes = await cached.file.readAsBytes();
      final mimeType =
          cached.mimeType ?? ProfileImageCacheService.detectMimeType(bytes);
      if (bytes.isEmpty || bytes.length > 1024 * 1024 || mimeType == null) {
        await ProfileImageCacheService.instance.remove(ownerId);
        return false;
      }
      final response = await api.uploadProfileImage(
        imageType: cached.imageType,
        mimeType: mimeType,
        imageData: bytes,
      );
      if (response?.succeeded == true) {
        await ProfileImageCacheService.instance.save(
          ownerId,
          bytes: bytes,
          imageType: cached.imageType,
          mimeType: mimeType,
          pendingUpload: false,
        );
        return true;
      }
    } catch (_) {
      // Ignore when local storage is unavailable in non-device environments.
    }
    return false;
  }

  Future<bool> _performStockSync() async {
    final api = JengaApiService.instance;
    if (api.authToken == null ||
        api.sessionEmail != currentUser?.email.toLowerCase()) {
      return false;
    }
    final prefs = await SharedPreferences.getInstance();
    final syncKey = _stockSyncKey(currentUser!.id);
    final hasPendingLocalChanges = prefs.getBool(syncKey) ?? false;
    if (hasPendingLocalChanges && inventoryOwnerId == currentUser!.id) {
      // Never let an empty offline cache replace a populated account inventory.
      if (items.isEmpty) {
        final remoteItems = await api.fetchAccountStock();
        if (remoteItems == null) return false;
        if (remoteItems.isNotEmpty) {
          items = remoteItems.map(StockItem.fromJson).toList();
          inventoryOwnerId = currentUser!.id;
          await _persistItemsLocally();
          prefetchStockImages();
          await prefs.setBool(syncKey, false);
          hasUnsyncedStock.value = false;
          inventoryRevision.value++;
          return true;
        }
      }
      final saved = await _replaceAccountStock(
        api,
        sourceDeviceToken: FirebasePushService.instance.currentToken,
      );
      if (!saved) return false;
      await prefs.setBool(syncKey, false);
      hasUnsyncedStock.value = false;
      prefetchStockImages();
      inventoryRevision.value++;
      return true;
    }
    final remoteItems = await api.fetchAccountStock();
    if (remoteItems == null) return false;

    if (remoteItems.isEmpty &&
        items.isNotEmpty &&
        inventoryOwnerId == currentUser?.id) {
      final saved = await _replaceAccountStock(
        api,
        sourceDeviceToken: FirebasePushService.instance.currentToken,
      );
      if (saved) {
        await prefs.setBool(syncKey, false);
        hasUnsyncedStock.value = false;
      }
      return saved;
    }

    items = remoteItems.map(StockItem.fromJson).toList();
    inventoryOwnerId = currentUser?.id;
    await _persistItemsLocally();
    prefetchStockImages();
    await prefs.setBool(syncKey, false);
    hasUnsyncedStock.value = false;
    inventoryRevision.value++;
    return true;
  }

  String _stockSyncKey(String userId) {
    final safeId = userId.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
    return 'jengabiz_stock_sync_pending_$safeId';
  }

  Future<void>? _prefetchFuture;
  bool _prefetchPendingRerun = false;
  bool _prefetchPendingForce = false;

  Future<void> prefetchStockImages({bool forceRefresh = false}) {
    final active = _prefetchFuture;
    if (active != null) {
      _prefetchPendingRerun = true;
      if (forceRefresh) _prefetchPendingForce = true;
      return active;
    }
    final owner = currentUser?.id ?? inventoryOwnerId ?? '';
    final api = JengaApiService.instance;
    final snapshot = List<StockItem>.from(items);
    if (snapshot.isEmpty) return Future<void>.value();
    _prefetchPendingRerun = false;
    _prefetchPendingForce = false;

    final future = () async {
      try {
        const concurrency = 6;
        var nextIndex = 0;
        Future<void> worker() async {
          while (nextIndex < snapshot.length) {
            final item = snapshot[nextIndex++];
            final cacheKey =
                StockImageCacheService.itemKeyForUrl(item.imageUrl);
            if (cacheKey == null) continue;
            if (!forceRefresh &&
                StockImageCacheService.instance.peekMemory(owner, cacheKey) !=
                    null) {
              continue;
            }
            await StockImageCacheService.instance
                .ensureCached(
                  ownerId: owner,
                  itemId: cacheKey,
                  forceRefresh: forceRefresh,
                  fetcher: () {
                    if (item.imageUrl.startsWith('stock-image:')) {
                      return api.fetchStockImage(cacheKey);
                    }
                    final uri = Uri.tryParse(item.imageUrl);
                    if (uri == null || !uri.hasAuthority) {
                      return Future<Uint8List?>.value(null);
                    }
                    return api.fetchRemoteImage(uri);
                  },
                )
                .catchError((_) => null);
          }
        }

        await Future.wait(
          List.generate(concurrency, (_) => worker()),
        );
      } finally {
        _prefetchFuture = null;
        if (_prefetchPendingRerun) {
          final nextForce = _prefetchPendingForce;
          _prefetchPendingRerun = false;
          _prefetchPendingForce = false;
          unawaited(prefetchStockImages(forceRefresh: nextForce));
        }
      }
    }();
    _prefetchFuture = future;
    return future;
  }

  Future<void> _refreshStockWidget() async {
    try {
      final preferences = await SharedPreferences.getInstance();
      final unitsInStock =
          items.fold<int>(0, (total, item) => total + item.stockRemaining);
      final lowStockCount =
          items.where((item) => item.isLowStock || item.isOutOfStock).length;
      await preferences.setString(
        'jengabiz_widget_summary',
        jsonEncode({
          'shopName': currentUser?.shopName ?? 'Your shop',
          'itemCount': items.length,
          'unitsInStock': unitsInStock,
          'lowStockCount': lowStockCount,
        }),
      );
      await _stockWidgetChannel.invokeMethod<void>('refresh');
    } on MissingPluginException {
      // Non-Android test targets don't have the native home-screen widget.
    } on PlatformException {
      // Widget refresh failure should not block inventory changes.
    } catch (_) {
      // Keep the app usable if widget summary storage is unavailable.
    }
  }

  Future<JengaUser> createAccount({
    required String name,
    required String shopName,
    required String phone,
    required String email,
    required String password,
    String? accountId,
    String? accountCreatedAt,
    String country = '',
    String county = '',
    String referralCode = '',
  }) async {
    final prefs = await SharedPreferences.getInstance();
    final normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail.isEmpty || !normalizedEmail.contains('@')) {
      throw const FormatException('A valid email address is required.');
    }
    if (users.any((user) => user.email.toLowerCase() == normalizedEmail)) {
      throw const FormatException('An account with this email already exists.');
    }
    final salt = List<int>.generate(16, (_) => Random.secure().nextInt(256))
        .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
        .join();
    final newUser = JengaUser(
      id: accountId ?? 'usr_${DateTime.now().millisecondsSinceEpoch}',
      name: name.trim().isEmpty ? 'Shop Owner' : name.trim(),
      shopName: shopName.trim().isEmpty ? 'My Duka' : shopName.trim(),
      phone: phone.trim().isEmpty ? '+254 700 000 000' : phone.trim(),
      email: normalizedEmail,
      country: country.trim(),
      county: county.trim(),
      referralCode: referralCode.trim().toUpperCase(),
      createdAt: accountCreatedAt ?? DateTime.now().toIso8601String(),
      passwordSalt: salt,
      passwordHash: await hashPassword(password, salt),
    );

    users.add(newUser);
    await _saveLocalPasswordCredential(newUser);
    await _activateLocalUser(newUser);

    await _persistUsersList(prefs);
    await prefs.setString('current_user_id', newUser.id);
    await JengaCacheService.instance
        .set('user:${newUser.id}', _publicUserJson(newUser));

    return newUser;
  }

  Future<JengaUser> persistAuthenticatedAccount({
    required Map<String, dynamic> profile,
    String? password,
  }) async {
    final email = (profile['email'] as String? ?? '').trim().toLowerCase();
    if (email.isEmpty || !email.contains('@')) {
      throw const FormatException('The server returned an invalid account.');
    }
    final existingLocalUser = findUser(email);
    if (inventoryOwnerId != null) {
      await _saveInventorySnapshot(inventoryOwnerId!, items);
    }
    List<StockItem>? existingLocalStock;
    if (existingLocalUser != null) {
      existingLocalStock = inventoryOwnerId == existingLocalUser.id
          ? List<StockItem>.from(items)
          : await _readInventorySnapshot(existingLocalUser.id);
    }

    final salt = password == null
        ? existingLocalUser?.passwordSalt
        : List<int>.generate(16, (_) => Random.secure().nextInt(256))
            .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
            .join();
    final user = JengaUser(
      id: profile['id'] as String? ??
          'usr_${DateTime.now().millisecondsSinceEpoch}',
      name: profile['name'] as String? ?? 'Shop Owner',
      shopName: profile['shopName'] as String? ?? 'My Duka',
      phone: profile['phone'] as String? ?? '',
      email: email,
      country:
          profile['country'] as String? ?? existingLocalUser?.country ?? '',
      county: profile['county'] as String? ?? existingLocalUser?.county ?? '',
      referralCode: profile['referralCode'] as String? ??
          existingLocalUser?.referralCode ??
          '',
      createdAt:
          profile['createdAt'] as String? ?? DateTime.now().toIso8601String(),
      passwordSalt: salt,
      passwordHash: password == null
          ? existingLocalUser?.passwordHash
          : await hashPassword(password, salt!),
    );
    users.removeWhere((saved) => saved.email.toLowerCase() == email);
    users.add(user);
    await _saveLocalPasswordCredential(user);
    currentUser = user;
    shouldResumeSavedSession = true;
    if (existingLocalStock != null) {
      items = existingLocalStock;
    } else {
      items = await _readInventorySnapshot(user.id) ?? <StockItem>[];
    }
    inventoryOwnerId = user.id;
    final prefs = await SharedPreferences.getInstance();
    await _persistUsersList(prefs);
    await prefs.setString('current_user_id', user.id);
    await prefs.setBool(_localSessionActiveKey, true);
    await _persistItemsLocally();
    prefetchStockImages();
    await NotificationCenterService.instance.setAccountScope(user.email);
    unawaited(ProfileImageCacheService.instance
        .ensureSynced(user.id.trim().toLowerCase(), forceRemote: true)
        .catchError((_) {}));
    return user;
  }

  JengaUser? findUser(String emailOrPhone) {
    final query = emailOrPhone.trim().toLowerCase();
    final found = users.where((u) =>
        u.email.toLowerCase() == query ||
        u.phone.replaceAll(' ', '') == query.replaceAll(' ', ''));
    return found.isEmpty ? null : found.first;
  }

  Future<bool> login(String emailOrPhone, String password) async {
    final valid = await verifyLocalPassword(emailOrPhone, password);
    if (!valid) return false;
    final user = findUser(emailOrPhone);
    if (user == null) return false;
    await _activateLocalUser(user);
    return true;
  }

  Future<bool> verifyLocalPassword(String emailOrPhone, String password) async {
    final user = findUser(emailOrPhone);
    if (user == null ||
        user.passwordSalt == null ||
        user.passwordHash == null) {
      return false;
    }
    final candidate = await hashPassword(password, user.passwordSalt!);
    return _constantTimeEquals(candidate, user.passwordHash!);
  }

  Future<bool> loginWithBiometrics() async {
    if (users.isEmpty) return false;
    final user = currentUser ?? users.first;
    await _activateLocalUser(user);
    return true;
  }

  Future<bool> setPasswordForLegacyAccount(
      String emailOrPhone, String password) async {
    final index =
        users.indexWhere((user) => user.id == findUser(emailOrPhone)?.id);
    if (index < 0) return false;
    final salt = List<int>.generate(16, (_) => Random.secure().nextInt(256))
        .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
        .join();
    final oldUser = users[index];
    users[index] = JengaUser(
      id: oldUser.id,
      name: oldUser.name,
      shopName: oldUser.shopName,
      phone: oldUser.phone,
      email: oldUser.email,
      country: oldUser.country,
      county: oldUser.county,
      referralCode: oldUser.referralCode,
      createdAt: oldUser.createdAt,
      passwordSalt: salt,
      passwordHash: await hashPassword(password, salt),
    );
    await _saveLocalPasswordCredential(users[index]);
    await _activateLocalUser(users[index]);
    final prefs = await SharedPreferences.getInstance();
    await _persistUsersList(prefs);
    await prefs.setString('current_user_id', currentUser!.id);
    return true;
  }

  Future<void> _persistUsersList(SharedPreferences prefs) async {
    final encoded = jsonEncode(users.map(_publicUserJson).toList());
    final sealed = await SecureLocalVault.instance.sealString(encoded);
    await prefs.setString('jengabiz_users', sealed);
  }

  String _localAuthKey(String email) =>
      'jengabiz_local_auth_${email.trim().toLowerCase()}';

  Map<String, dynamic> _publicUserJson(JengaUser user) {
    final map = user.toJson();
    map.remove('passwordSalt');
    map.remove('passwordHash');
    return map;
  }

  Future<void> _saveLocalPasswordCredential(JengaUser user) async {
    if (user.passwordSalt == null || user.passwordHash == null) return;
    final key = _localAuthKey(user.email);
    final payload = jsonEncode({
      'salt': user.passwordSalt,
      'hash': user.passwordHash,
    });
    _fallbackLocalAuth[key] = {
      'salt': user.passwordSalt!,
      'hash': user.passwordHash!,
    };
    try {
      await _secureStorage.write(key: key, value: payload);
    } on MissingPluginException {
      // Headless unit tests keep credentials in the in-memory fallback.
    } on PlatformException {
      // Keep the in-memory fallback if secure storage is temporarily locked.
    }
  }

  Future<JengaUser> _hydrateLocalPasswordCredential(JengaUser user) async {
    if (user.passwordSalt != null && user.passwordHash != null) {
      await _saveLocalPasswordCredential(user);
      return user;
    }
    final key = _localAuthKey(user.email);
    String? raw;
    try {
      raw = await _secureStorage.read(key: key);
    } on MissingPluginException {
      raw = null;
    } on PlatformException {
      raw = null;
    }
    String? salt;
    String? hash;
    if (raw != null) {
      try {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          salt = decoded['salt'] as String?;
          hash = decoded['hash'] as String?;
        }
      } catch (_) {}
    } else if (_fallbackLocalAuth.containsKey(key)) {
      salt = _fallbackLocalAuth[key]!['salt'];
      hash = _fallbackLocalAuth[key]!['hash'];
    }
    if (salt == null || hash == null) return user;
    return JengaUser(
      id: user.id,
      name: user.name,
      shopName: user.shopName,
      phone: user.phone,
      email: user.email,
      country: user.country,
      county: user.county,
      referralCode: user.referralCode,
      createdAt: user.createdAt,
      passwordSalt: salt,
      passwordHash: hash,
    );
  }

  bool _constantTimeEquals(String a, String b) {
    if (a.length != b.length) return false;
    var difference = 0;
    for (var i = 0; i < a.length; i++) {
      difference |= a.codeUnitAt(i) ^ b.codeUnitAt(i);
    }
    return difference == 0;
  }

  String _pendingOfflineSignupKey(String email) =>
      'jengabiz_pending_offline_signup_${email.trim().toLowerCase()}';

  String _pendingOfflineVerifyKey(String email) =>
      'jengabiz_pending_offline_verify_${email.trim().toLowerCase()}';

  String _pendingOfflineNotifiedKey(String email) =>
      'jengabiz_offline_verify_notified_${email.trim().toLowerCase()}';

  Future<void> markPendingOfflineSignup(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_pendingOfflineSignupKey(normalized), true);
    await markPendingOfflineVerification(normalized);
  }

  Future<bool> isPendingOfflineSignup(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return false;
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_pendingOfflineSignupKey(normalized)) ?? false;
  }

  Future<void> clearPendingOfflineSignup(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_pendingOfflineSignupKey(normalized), false);
    await clearPendingOfflineVerification(normalized);
  }

  Future<void> markPendingOfflineVerification(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_pendingOfflineVerifyKey(normalized), true);
    await prefs.setBool(_pendingOfflineNotifiedKey(normalized), false);
    if (currentUser?.email.toLowerCase() == normalized &&
        JengaApiService.instance.authToken == null) {
      needsOnlineEmailVerification.value = true;
    }
  }

  Future<bool> isPendingOfflineVerification(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return false;
    final prefs = await SharedPreferences.getInstance();
    return (prefs.getBool(_pendingOfflineVerifyKey(normalized)) ?? false) ||
        (prefs.getBool(_pendingOfflineSignupKey(normalized)) ?? false);
  }

  Future<void> clearPendingOfflineVerification(String email) async {
    final normalized = email.trim().toLowerCase();
    if (normalized.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_pendingOfflineVerifyKey(normalized), false);
    await prefs.setBool(_pendingOfflineNotifiedKey(normalized), false);
    needsOnlineEmailVerification.value = false;
    serverOnlineForVerification.value = false;
    _ephemeralSessionPassword = null;
    await NotificationCenterService.instance
        .markOfflineVerificationDone(normalized);
  }

  Future<bool> checkServerOnlineAndSync({
    JengaApiService? apiService,
    bool notifyIfOfflineUser = true,
  }) async {
    final api = apiService ?? JengaApiService.instance;
    final user = currentUser;
    if (user == null) return false;

    if (api.authToken != null &&
        api.sessionEmail?.trim().toLowerCase() == user.email.toLowerCase()) {
      needsOnlineEmailVerification.value = false;
      serverOnlineForVerification.value = false;
      final hasPending = await hasPendingStockSync();
      var synced = false;
      if (hasPending) {
        synced = await syncStockWithServer();
      }
      unawaited(syncPendingProfileImage().catchError((_) => false));
      return synced;
    }

    final pendingVerify = await isPendingOfflineVerification(user.email);
    needsOnlineEmailVerification.value = pendingVerify;
    if (!pendingVerify) {
      serverOnlineForVerification.value = false;
      return false;
    }

    final reachable = await api.checkServerHealth();
    serverOnlineForVerification.value = reachable;
    final prefs = await SharedPreferences.getInstance();
    final notifiedKey = _pendingOfflineNotifiedKey(user.email);
    if (!reachable) {
      await prefs.setBool(notifiedKey, false);
      return false;
    }

    final alreadyNotified = prefs.getBool(notifiedKey) ?? false;
    if (notifyIfOfflineUser && !alreadyNotified) {
      await prefs.setBool(notifiedKey, true);
      await StockNotificationService.instance.notifyOfflineVerificationOnline(
        email: user.email,
      );
    }
    return true;
  }

  Future<List<Map<String, dynamic>>> stockMetadataForMigration(
      String userId) async {
    final raw = await stockForAccount(userId);
    return raw.map((item) {
      final copy = Map<String, dynamic>.from(item);
      final imageUrl = copy['imageUrl'] as String? ?? '';
      if (imageUrl.startsWith('data:image/')) {
        copy['imageUrl'] = '';
      }
      return copy;
    }).toList();
  }

  Future<void> markStockSyncPendingForCurrentUser() async {
    final ownerId = currentUser?.id ?? inventoryOwnerId;
    if (ownerId == null || ownerId.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_stockSyncKey(ownerId), true);
    hasUnsyncedStock.value = true;
  }

  Future<void> logout() async {
    _backgroundSyncTimer?.cancel();
    _backgroundSyncTimer = null;
    currentUser = null;
    shouldResumeSavedSession = false;
    hasUnsyncedStock.value = false;
    needsOnlineEmailVerification.value = false;
    serverOnlineForVerification.value = false;
    _ephemeralSessionPassword = null;
    ProfileImageCacheService.instance.clearMemory();
    StockImageCacheService.instance.clearMemory();
    final deviceToken = FirebasePushService.instance.currentToken;
    final apiLogout =
        JengaApiService.instance.logoutAccount(deviceToken: deviceToken);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove('current_user_id');
      await prefs.setBool(_localSessionActiveKey, false);
    } catch (_) {
      // The in-memory account and secure API session are already cleared.
    }
    await NotificationCenterService.instance.setAccountScope(null);
    inventoryRevision.value++;
    await apiLogout;
  }

  Future<void> clearRejectedSession() async {
    _backgroundSyncTimer?.cancel();
    _backgroundSyncTimer = null;
    await JengaApiService.instance.clearSession();
    currentUser = null;
    shouldResumeSavedSession = false;
    hasUnsyncedStock.value = false;
    needsOnlineEmailVerification.value = false;
    serverOnlineForVerification.value = false;
    _ephemeralSessionPassword = null;
    ProfileImageCacheService.instance.clearMemory();
    StockImageCacheService.instance.clearMemory();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('current_user_id');
    await prefs.setBool(_localSessionActiveKey, false);
    await NotificationCenterService.instance.setAccountScope(null);
    inventoryRevision.value++;
  }

  Future<bool> adjustStock(String itemId, int delta) async {
    final idx = items.indexWhere((it) => it.id == itemId);
    if (idx != -1) {
      final it = items[idx];
      final remaining = it.stockRemaining;
      final sold = it.unitsSold;
      it.stockRemaining = (remaining + delta).clamp(0, 99999);
      if (delta < 0) it.unitsSold += remaining - it.stockRemaining;
      final saved = await saveItems();
      if (!saved) {
        it.stockRemaining = remaining;
        it.unitsSold = sold;
      }
      return saved;
    }
    return false;
  }

  Future<bool> setStock(String itemId, int newQuantity) async {
    final idx = items.indexWhere((it) => it.id == itemId);
    if (idx != -1) {
      final previous = items[idx].stockRemaining;
      items[idx].stockRemaining = newQuantity.clamp(0, 99999);
      final saved = await saveItems();
      if (!saved) items[idx].stockRemaining = previous;
      return saved;
    }
    return false;
  }

  Future<bool> saveStockItem(StockItem item) async {
    final index = items.indexWhere((saved) => saved.id == item.id);
    final previousItems = List<StockItem>.from(items);
    if (index == -1) {
      items.insert(0, item);
    } else {
      items[index] = item;
    }
    final saved = await saveItems();
    if (!saved) items = previousItems;
    return saved;
  }

  Future<bool> deleteStockItem(String itemId) async {
    final previousItems = List<StockItem>.from(items);
    items.removeWhere((item) => item.id == itemId);
    final saved = await saveItems();
    if (!saved) items = previousItems;
    if (saved) {
      final ownerId = currentUser?.id ?? inventoryOwnerId;
      if (ownerId != null) {
        try {
          await StockImageCacheService.instance.removeImage(ownerId, itemId);
        } catch (_) {}
      }
    }
    return saved;
  }

  List<String> getCategories() {
    final set = <String>{'All'};
    for (final it in items) {
      set.add(it.category);
    }
    return set.toList();
  }
}
