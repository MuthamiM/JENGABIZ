import 'dart:async';

import 'package:flutter/material.dart';

import '../services/db_service.dart';
import '../services/mpesa_sms_service.dart';

const _kMpesaGreen = Color(0xFF00A859);
const _kMpesaBg = Color(0xFFF8F9FA);
const _kInk = Color(0xFF17162A);
const _kMuted = Color(0xFF777487);
const _kLine = Color(0xFFE4E6F0);
const _kBlue = Color(0xFF1E6BFF);

class MpesaTransactionsScreen extends StatefulWidget {
  const MpesaTransactionsScreen({
    super.key,
    required this.onBack,
  });

  final VoidCallback onBack;

  @override
  State<MpesaTransactionsScreen> createState() =>
      _MpesaTransactionsScreenState();
}

class _MpesaTransactionsScreenState extends State<MpesaTransactionsScreen> {
  final MpesaSmsService _smsService = MpesaSmsService.instance;
  bool _hasPermission = false;
  String _filter = 'All'; // 'All', 'Received', 'Unrecorded', 'Sent/Paid'

  @override
  void initState() {
    super.initState();
    _checkPermission();
    _smsService.transactions.addListener(_onDataChanged);
  }

  @override
  void dispose() {
    _smsService.transactions.removeListener(_onDataChanged);
    super.dispose();
  }

  void _onDataChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _checkPermission() async {
    final granted = await _smsService.hasPermission();
    if (mounted) {
      setState(() => _hasPermission = granted);
      if (granted) {
        unawaited(_smsService.syncTransactions());
      }
    }
  }

  Future<void> _requestPermission() async {
    final granted = await _smsService.requestPermission();
    if (mounted) {
      setState(() => _hasPermission = granted);
      if (granted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('M-Pesa SMS access enabled for business transactions.'),
            backgroundColor: _kMpesaGreen,
          ),
        );
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('SMS permission is required to read M-Pesa receipts.'),
            backgroundColor: Color(0xFFDC2626),
          ),
        );
      }
    }
  }

  List<MpesaTransaction> get _filteredTransactions {
    final all = _smsService.transactions.value;
    switch (_filter) {
      case 'Received':
        return all
            .where((t) => t.type == MpesaTransactionType.received)
            .toList();
      case 'Unrecorded':
        return all
            .where((t) =>
                t.type == MpesaTransactionType.received && !t.isRecordedAsSale)
            .toList();
      case 'Sent/Paid':
        return all
            .where((t) =>
                t.type == MpesaTransactionType.sent ||
                t.type == MpesaTransactionType.paid)
            .toList();
      default:
        return all;
    }
  }

  String _formatKES(double amount) {
    return 'KES ${amount.toStringAsFixed(2).replaceAllMapped(
          RegExp(r'(\d{1,3})(?=(\d{3})+(?!\d))'),
          (Match m) => '${m[1]},',
        )}';
  }

  String _formatDate(DateTime dt) {
    final now = DateTime.now();
    final isToday =
        dt.year == now.year && dt.month == now.month && dt.day == now.day;
    final hour = dt.hour > 12 ? dt.hour - 12 : (dt.hour == 0 ? 12 : dt.hour);
    final ampm = dt.hour >= 12 ? 'PM' : 'AM';
    final minute = dt.minute.toString().padLeft(2, '0');
    final timeStr = '$hour:$minute $ampm';

    if (isToday) return 'Today at $timeStr';
    return '${dt.day}/${dt.month}/${dt.year} $timeStr';
  }

  Future<void> _showRecordSaleDialog(MpesaTransaction tx) async {
    final items = JengaDB.instance.items;
    if (items.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('No products in stock inventory to link.'),
        ),
      );
      return;
    }

    // Sort items so exact price matches appear at the top
    final sortedItems = List<StockItem>.from(items)
      ..sort((a, b) {
        final aMatch = a.price == tx.amount;
        final bMatch = b.price == tx.amount;
        if (aMatch && !bMatch) return -1;
        if (!aMatch && bMatch) return 1;
        return a.name.compareTo(b.name);
      });

    final selected = await showModalBottomSheet<StockItem>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) {
        return DraggableScrollableSheet(
          initialChildSize: 0.7,
          minChildSize: 0.5,
          maxChildSize: 0.95,
          expand: false,
          builder: (context, scrollController) {
            return Column(
              children: [
                Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.symmetric(vertical: 12),
                  decoration: BoxDecoration(
                    color: Colors.grey.shade300,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text(
                            'Record as Sale',
                            style: TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w800,
                              color: _kInk,
                            ),
                          ),
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 10, vertical: 4),
                            decoration: BoxDecoration(
                              color: _kMpesaGreen.withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text(
                              _formatKES(tx.amount),
                              style: const TextStyle(
                                color: _kMpesaGreen,
                                fontWeight: FontWeight.w800,
                                fontSize: 13,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Select the item paid for by ${tx.party} (${tx.code}):',
                        style: const TextStyle(color: _kMuted, fontSize: 12),
                      ),
                    ],
                  ),
                ),
                const Divider(height: 24),
                Expanded(
                  child: ListView.separated(
                    controller: scrollController,
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    itemCount: sortedItems.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 8),
                    itemBuilder: (ctx, index) {
                      final item = sortedItems[index];
                      final isPriceMatch = item.price == tx.amount;
                      return ListTile(
                        onTap: () => Navigator.pop(ctx, item),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                          side: BorderSide(
                            color: isPriceMatch ? _kMpesaGreen : _kLine,
                            width: isPriceMatch ? 1.5 : 1.0,
                          ),
                        ),
                        tileColor: isPriceMatch
                            ? _kMpesaGreen.withValues(alpha: 0.05)
                            : Colors.white,
                        title: Text(
                          item.name,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 14,
                          ),
                        ),
                        subtitle: Text(
                          '${item.category} • ${item.stockRemaining} in stock',
                          style: const TextStyle(fontSize: 11, color: _kMuted),
                        ),
                        trailing: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            Text(
                              _formatKES(item.price),
                              style: TextStyle(
                                fontWeight: FontWeight.w800,
                                fontSize: 13,
                                color: isPriceMatch ? _kMpesaGreen : _kInk,
                              ),
                            ),
                            if (isPriceMatch)
                              const Text(
                                'Exact match',
                                style: TextStyle(
                                  color: _kMpesaGreen,
                                  fontSize: 9,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
              ],
            );
          },
        );
      },
    );

    if (selected != null) {
      final success = await _smsService.recordAsSale(
        transaction: tx,
        item: selected,
      );
      if (mounted) {
        if (success) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('Sale recorded: 1x ${selected.name} for ${_formatKES(tx.amount)}'),
              backgroundColor: _kMpesaGreen,
            ),
          );
        } else {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('Could not update inventory. Try again.'),
            ),
          );
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final syncing = _smsService.isSyncing.value;
    final transactions = _filteredTransactions;
    final todayTotal = _smsService.todayReceivedTotal;
    final unrecorded = _smsService.unrecordedCount;

    return Scaffold(
      backgroundColor: _kMpesaBg,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        surfaceTintColor: Colors.transparent,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_rounded, color: _kInk),
          onPressed: widget.onBack,
        ),
        title: const Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'M-PESA Business',
              style: TextStyle(
                color: _kInk,
                fontWeight: FontWeight.w800,
                fontSize: 16,
              ),
            ),
            Text(
              'Official business receipts only',
              style: TextStyle(color: _kMpesaGreen, fontSize: 10, fontWeight: FontWeight.w700),
            ),
          ],
        ),
        actions: [
          if (_hasPermission)
            IconButton(
              icon: syncing
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: _kMpesaGreen),
                    )
                  : const Icon(Icons.sync_rounded, color: _kInk),
              tooltip: 'Sync M-Pesa SMS',
              onPressed: syncing ? null : () => _smsService.syncTransactions(),
            ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (!_hasPermission) _buildPermissionBanner(),
            if (_hasPermission) ...[
              _buildKpiCard(todayTotal, unrecorded),
              _buildFilterChips(),
            ],
            Expanded(
              child: !_hasPermission
                  ? _buildPermissionExplainer()
                  : (transactions.isEmpty
                      ? _buildEmptyState()
                      : RefreshIndicator(
                          onRefresh: () => _smsService.syncTransactions(),
                          color: _kMpesaGreen,
                          child: ListView.separated(
                            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                            itemCount: transactions.length,
                            separatorBuilder: (_, __) =>
                                const SizedBox(height: 10),
                            itemBuilder: (ctx, index) {
                              return _buildTransactionCard(
                                  transactions[index]);
                            },
                          ),
                        )),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPermissionBanner() {
    return Container(
      width: double.infinity,
      color: const Color(0xFFFEF3C7),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Row(
        children: [
          const Icon(Icons.sms_outlined, color: Color(0xFFD97706), size: 20),
          const SizedBox(width: 10),
          const Expanded(
            child: Text(
              'SMS access required to read M-Pesa receipts',
              style: TextStyle(
                color: Color(0xFF92400E),
                fontSize: 12,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          TextButton(
            onPressed: _requestPermission,
            style: TextButton.styleFrom(
              foregroundColor: const Color(0xFFB45309),
              visualDensity: VisualDensity.compact,
            ),
            child: const Text('ALLOW', style: TextStyle(fontWeight: FontWeight.w800)),
          ),
        ],
      ),
    );
  }

  Widget _buildPermissionExplainer() {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Container(
              width: 80,
              height: 80,
              decoration: BoxDecoration(
                color: _kMpesaGreen.withValues(alpha: 0.1),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.account_balance_wallet_rounded,
                size: 40,
                color: _kMpesaGreen,
              ),
            ),
            const SizedBox(height: 20),
            const Text(
              'Automatic M-PESA Sales Sync',
              textAlign: TextAlign.center,
              style: TextStyle(
                color: _kInk,
                fontSize: 19,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 10),
            const Text(
              'Allow JengaBiz to read incoming M-PESA payment SMS on this phone. The app automatically detects customer payments and lets you record sales with 1 tap.\n\nStrict Privacy: Only messages from MPESA are read. Personal texts, banking, and OTP messages are strictly ignored.',
              textAlign: TextAlign.center,
              style: TextStyle(
                color: _kMuted,
                fontSize: 13,
                height: 1.5,
              ),
            ),
            const SizedBox(height: 24),
            SizedBox(
              width: double.infinity,
              height: 48,
              child: FilledButton.icon(
                onPressed: _requestPermission,
                icon: const Icon(Icons.security_rounded, size: 18),
                label: const Text(
                  'Allow M-PESA SMS Access',
                  style: TextStyle(fontWeight: FontWeight.w800),
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: _kMpesaGreen,
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildKpiCard(double todayTotal, int unrecorded) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: _kLine),
        boxShadow: const [
          BoxShadow(
            color: Color(0x08000000),
            blurRadius: 8,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'TODAY\'S M-PESA SALES',
                  style: TextStyle(
                    color: _kMuted,
                    fontSize: 10,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.5,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  _formatKES(todayTotal),
                  style: const TextStyle(
                    color: _kInk,
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
          ),
          if (unrecorded > 0)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: const Color(0xFFFEF3C7),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: [
                  const Icon(Icons.pending_actions_rounded,
                      size: 14, color: Color(0xFFD97706)),
                  const SizedBox(width: 4),
                  Text(
                    '$unrecorded unrecorded',
                    style: const TextStyle(
                      color: Color(0xFFB45309),
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildFilterChips() {
    final filters = ['All', 'Received', 'Unrecorded', 'Sent/Paid'];
    return Container(
      height: 44,
      margin: const EdgeInsets.symmetric(vertical: 6),
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        scrollDirection: Axis.horizontal,
        itemCount: filters.length,
        separatorBuilder: (_, __) => const SizedBox(width: 8),
        itemBuilder: (ctx, index) {
          final f = filters[index];
          final selected = _filter == f;
          return ChoiceChip(
            label: Text(
              f,
              style: TextStyle(
                color: selected ? Colors.white : _kInk,
                fontSize: 12,
                fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
              ),
            ),
            selected: selected,
            onSelected: (_) => setState(() => _filter = f),
            selectedColor: _kMpesaGreen,
            backgroundColor: Colors.white,
            side: BorderSide(
              color: selected ? _kMpesaGreen : _kLine,
            ),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
            showCheckmark: false,
          );
        },
      ),
    );
  }

  Widget _buildTransactionCard(MpesaTransaction tx) {
    final isReceived = tx.type == MpesaTransactionType.received;
    final color = isReceived ? _kMpesaGreen : const Color(0xFFD97706);
    final icon = isReceived
        ? Icons.arrow_downward_rounded
        : Icons.arrow_upward_rounded;

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: _kLine),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.1),
                  shape: BoxShape.circle,
                ),
                child: Icon(icon, color: color, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      tx.party,
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 14,
                        color: _kInk,
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${tx.code}${tx.phone != null ? ' • ${tx.phone}' : ''}',
                      style: const TextStyle(color: _kMuted, fontSize: 11),
                    ),
                  ],
                ),
              ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    '${isReceived ? '+' : '-'} ${_formatKES(tx.amount)}',
                    style: TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 14,
                      color: color,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    _formatDate(tx.date),
                    style: const TextStyle(color: _kMuted, fontSize: 10),
                  ),
                ],
              ),
            ],
          ),
          if (isReceived) ...[
            const SizedBox(height: 10),
            const Divider(height: 1),
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                if (tx.isRecordedAsSale)
                  Row(
                    children: [
                      const Icon(Icons.check_circle_rounded,
                          size: 14, color: _kMpesaGreen),
                      const SizedBox(width: 4),
                      Text(
                        'Recorded: ${tx.recordedStockItemName ?? 'Sale'}',
                        style: const TextStyle(
                          color: _kMpesaGreen,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  )
                else
                  const Text(
                    'Not yet linked to stock',
                    style: TextStyle(color: _kMuted, fontSize: 11),
                  ),
                if (!tx.isRecordedAsSale)
                  SizedBox(
                    height: 30,
                    child: FilledButton.icon(
                      onPressed: () => _showRecordSaleDialog(tx),
                      icon: const Icon(Icons.add_shopping_cart_rounded, size: 13),
                      label: const Text(
                        'Record as Sale',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
                      ),
                      style: FilledButton.styleFrom(
                        backgroundColor: _kBlue,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(horizontal: 10),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildEmptyState() {
    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(Icons.inbox_rounded, size: 48, color: Colors.grey.shade400),
          const SizedBox(height: 12),
          const Text(
            'No M-Pesa transactions found',
            style: TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 15,
              color: _kInk,
            ),
          ),
          const SizedBox(height: 6),
          const Text(
            'New customer M-PESA payments will automatically appear here.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: _kMuted),
          ),
        ],
      ),
    );
  }
}
