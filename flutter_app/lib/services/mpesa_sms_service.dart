import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'db_service.dart';
import 'secure_local_vault.dart';

enum MpesaTransactionType {
  received,
  sent,
  paid,
  other,
}

class MpesaTransaction {
  MpesaTransaction({
    required this.id,
    required this.code,
    required this.amount,
    required this.type,
    required this.party,
    this.phone,
    required this.date,
    required this.rawBody,
    this.balance,
    this.isRecordedAsSale = false,
    this.recordedStockItemId,
    this.recordedStockItemName,
  });

  final String id;
  final String code;
  final double amount;
  final MpesaTransactionType type;
  final String party;
  final String? phone;
  final DateTime date;
  final String rawBody;
  final double? balance;
  bool isRecordedAsSale;
  String? recordedStockItemId;
  String? recordedStockItemName;

  bool get isCustomerPayment => type == MpesaTransactionType.received;

  Map<String, dynamic> toJson() => {
        'id': id,
        'code': code,
        'amount': amount,
        'type': type.name,
        'party': party,
        'phone': phone,
        'date': date.millisecondsSinceEpoch,
        'rawBody': rawBody,
        'balance': balance,
        'isRecordedAsSale': isRecordedAsSale,
        'recordedStockItemId': recordedStockItemId,
        'recordedStockItemName': recordedStockItemName,
      };

  factory MpesaTransaction.fromJson(Map<String, dynamic> json) {
    return MpesaTransaction(
      id: json['id'] as String? ?? '',
      code: json['code'] as String? ?? '',
      amount: (json['amount'] as num?)?.toDouble() ?? 0.0,
      type: MpesaTransactionType.values.firstWhere(
        (t) => t.name == json['type'],
        orElse: () => MpesaTransactionType.other,
      ),
      party: json['party'] as String? ?? 'Customer',
      phone: json['phone'] as String?,
      date: DateTime.fromMillisecondsSinceEpoch(
        json['date'] as int? ?? DateTime.now().millisecondsSinceEpoch,
      ),
      rawBody: json['rawBody'] as String? ?? '',
      balance: (json['balance'] as num?)?.toDouble(),
      isRecordedAsSale: json['isRecordedAsSale'] as bool? ?? false,
      recordedStockItemId: json['recordedStockItemId'] as String?,
      recordedStockItemName: json['recordedStockItemName'] as String?,
    );
  }
}

class MpesaParser {
  static final RegExp _rxCode =
      RegExp(r'^([A-Z0-9]{8,12})\s+Confirmed\.', caseSensitive: false);
  static final RegExp _rxAmount =
      RegExp(r'Ksh\s*([0-9,]+(?:\.[0-9]{2})?)', caseSensitive: false);
  static final RegExp _rxReceived = RegExp(
      r'(?:received\s+from|from)\s+([A-Za-z\s]+?)(?:\s+([0-9]{10,12}))?\s+on\s+',
      caseSensitive: false);
  static final RegExp _rxPaid =
      RegExp(r'paid to\s+(.+?)\s+on\s+', caseSensitive: false);
  static final RegExp _rxSent =
      RegExp(r'sent to\s+(.+?)\s+on\s+', caseSensitive: false);
  static final RegExp _rxBalance = RegExp(
      r'balance is\s+Ksh\s*([0-9,]+(?:\.[0-9]{2})?)',
      caseSensitive: false);

  static MpesaTransaction? parse({
    required String id,
    required String address,
    required String body,
    required DateTime date,
  }) {
    final cleanBody = body.trim();
    if (cleanBody.isEmpty) return null;

    final codeMatch = _rxCode.firstMatch(cleanBody);
    final amtMatch = _rxAmount.firstMatch(cleanBody);
    if (amtMatch == null) return null;

    final code = codeMatch != null
        ? codeMatch.group(1)!.toUpperCase()
        : 'MP-${id.hashCode.abs().toString().padLeft(8, '0').substring(0, 8)}';

    final amtStr = amtMatch.group(1)!.replaceAll(',', '');
    final amount = double.tryParse(amtStr) ?? 0.0;
    if (amount <= 0) return null;

    final lower = cleanBody.toLowerCase();
    final isReceived = lower.contains('received') ||
        lower.contains('you have received') ||
        lower.contains('give ksh');
    final isPaid = lower.contains('paid to');
    final isSent = lower.contains('sent to');

    final type = isReceived
        ? MpesaTransactionType.received
        : (isPaid
            ? MpesaTransactionType.paid
            : (isSent ? MpesaTransactionType.sent : MpesaTransactionType.other));

    String party = 'M-Pesa Customer';
    String? phone;

    if (isReceived) {
      final m = _rxReceived.firstMatch(cleanBody);
      if (m != null) {
        var rawParty = m.group(1)?.trim() ?? '';
        rawParty = rawParty.replaceFirst(RegExp(r'^from\s+', caseSensitive: false), '').trim();
        if (rawParty.isNotEmpty) party = rawParty;
        phone = m.group(2)?.trim();
      }
    } else if (isPaid) {
      final m = _rxPaid.firstMatch(cleanBody);
      if (m != null) {
        party = m.group(1)?.trim() ?? 'Merchant';
      }
    } else if (isSent) {
      final m = _rxSent.firstMatch(cleanBody);
      if (m != null) {
        party = m.group(1)?.trim() ?? 'Recipient';
      }
    }

    double? balance;
    final balMatch = _rxBalance.firstMatch(cleanBody);
    if (balMatch != null) {
      balance = double.tryParse(balMatch.group(1)!.replaceAll(',', ''));
    }

    return MpesaTransaction(
      id: id.isNotEmpty ? id : code,
      code: code,
      amount: amount,
      type: type,
      party: party,
      phone: phone,
      date: date,
      rawBody: cleanBody,
      balance: balance,
    );
  }
}

class MpesaSmsService {
  MpesaSmsService._();
  static final MpesaSmsService instance = MpesaSmsService._();

  static const _channel = MethodChannel('com.dukaledger.duka_ledger/mpesa_sms');
  static const _storageKey = 'jengabiz_mpesa_transactions_v1';
  static const _enabledPrefKey = 'jengabiz_pref_mpesa_sms_sync';

  final ValueNotifier<List<MpesaTransaction>> transactions =
      ValueNotifier<List<MpesaTransaction>>([]);
  final ValueNotifier<bool> isSyncing = ValueNotifier<bool>(false);
  final ValueNotifier<bool> isEnabled = ValueNotifier<bool>(true);
  final ValueNotifier<bool> hasPermissionState = ValueNotifier<bool>(false);

  bool _initialized = false;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    final prefs = await SharedPreferences.getInstance();
    isEnabled.value = prefs.getBool(_enabledPrefKey) ?? true;
    await _loadPersistedTransactions();
    hasPermissionState.value = await hasPermission();
    if (isEnabled.value && hasPermissionState.value) {
      unawaited(syncTransactions());
    }
  }

  Future<void> setEnabled(bool enabled) async {
    isEnabled.value = enabled;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_enabledPrefKey, enabled);
    if (enabled) {
      await syncTransactions();
    }
  }

  Future<bool> hasPermission() async {
    try {
      final result = await _channel.invokeMethod<bool>('hasPermission');
      final val = result ?? false;
      hasPermissionState.value = val;
      return val;
    } on Object {
      hasPermissionState.value = false;
      return false;
    }
  }

  Future<bool> requestPermission() async {
    try {
      final result = await _channel.invokeMethod<bool>('requestPermission');
      final granted = result ?? false;
      hasPermissionState.value = granted;
      if (granted) {
        await syncTransactions();
      }
      return granted;
    } on Object {
      hasPermissionState.value = false;
      return false;
    }
  }

  Future<void> syncTransactions({int limit = 100}) async {
    if (isSyncing.value) return;
    isSyncing.value = true;
    try {
      final permitted = await hasPermission();
      if (!permitted) return;

      final rawList = await _channel.invokeListMethod<Map>('readMpesaMessages', {
        'limit': limit,
      });

      if (rawList == null) return;

      final current = Map<String, MpesaTransaction>.fromEntries(
        transactions.value.map((tx) => MapEntry(tx.code, tx)),
      );

      for (final raw in rawList) {
        final id = raw['id']?.toString() ?? '';
        final address = raw['address']?.toString() ?? '';
        final body = raw['body']?.toString() ?? '';
        final dateMs = raw['date'] as int? ?? DateTime.now().millisecondsSinceEpoch;
        final date = DateTime.fromMillisecondsSinceEpoch(dateMs);

        final parsed = MpesaParser.parse(
          id: id,
          address: address,
          body: body,
          date: date,
        );

        if (parsed != null) {
          final existing = current[parsed.code];
          if (existing != null) {
            // Keep user sales recording state
            parsed.isRecordedAsSale = existing.isRecordedAsSale;
            parsed.recordedStockItemId = existing.recordedStockItemId;
            parsed.recordedStockItemName = existing.recordedStockItemName;
          }
          current[parsed.code] = parsed;
        }
      }

      final updatedList = current.values.toList()
        ..sort((a, b) => b.date.compareTo(a.date));

      transactions.value = updatedList;
      await _persistTransactions();
    } catch (_) {
      // Keep existing transactions in local cache
    } finally {
      isSyncing.value = false;
    }
  }

  Future<bool> recordAsSale({
    required MpesaTransaction transaction,
    required StockItem item,
  }) async {
    final success = await JengaDB.instance.adjustStock(item.id, -1);
    if (success) {
      transaction.isRecordedAsSale = true;
      transaction.recordedStockItemId = item.id;
      transaction.recordedStockItemName = item.name;
      transactions.value = List.from(transactions.value);
      await _persistTransactions();
      return true;
    }
    return false;
  }

  Future<void> markAsRecorded(MpesaTransaction transaction, {String? note}) async {
    transaction.isRecordedAsSale = true;
    transaction.recordedStockItemName = note ?? 'Custom sale';
    transactions.value = List.from(transactions.value);
    await _persistTransactions();
  }

  Future<void> _loadPersistedTransactions() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_storageKey);
      if (raw != null && raw.isNotEmpty) {
        final wasPlaintext = !SecureLocalVault.isSealedString(raw);
        final jsonStr = await SecureLocalVault.instance.unsealString(
          raw,
          allowLegacyPlaintext: true,
        );
        final List list = jsonDecode(jsonStr);
        transactions.value = list
            .map((item) => MpesaTransaction.fromJson(Map<String, dynamic>.from(item)))
            .toList();
        if (wasPlaintext) {
          await _persistTransactions();
        }
      }
    } catch (_) {}
  }

  Future<void> _persistTransactions() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final jsonStr = jsonEncode(
        transactions.value.take(200).map((t) => t.toJson()).toList(),
      );
      final sealed = await SecureLocalVault.instance.sealString(jsonStr);
      await prefs.setString(_storageKey, sealed);
    } catch (_) {}
  }

  double get todayReceivedTotal {
    final now = DateTime.now();
    return transactions.value
        .where((t) =>
            t.type == MpesaTransactionType.received &&
            t.date.year == now.year &&
            t.date.month == now.month &&
            t.date.day == now.day)
        .fold<double>(0.0, (acc, t) => acc + t.amount);
  }

  int get unrecordedCount => transactions.value
      .where((t) => t.type == MpesaTransactionType.received && !t.isRecordedAsSale)
      .length;
}
