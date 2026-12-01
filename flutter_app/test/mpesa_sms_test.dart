import 'package:flutter_test/flutter_test.dart';
import 'package:duka_ledger/services/mpesa_sms_service.dart';

void main() {
  group('MpesaParser', () {
    test('parses customer payment received message with phone number', () {
      const body =
          'QA12BC34DE Confirmed. You have received Ksh1,500.00 from JOHN DOE 0712345678 on 27/11/26 at 10:30 AM. New M-PESA balance is Ksh5,400.00. Transaction cost, Ksh0.00.';
      final dt = DateTime(2026, 11, 27, 10, 30);
      final tx = MpesaParser.parse(
        id: '1',
        address: 'MPESA',
        body: body,
        date: dt,
      );

      expect(tx, isNotNull);
      expect(tx!.code, equals('QA12BC34DE'));
      expect(tx.amount, equals(1500.0));
      expect(tx.type, equals(MpesaTransactionType.received));
      expect(tx.party, contains('JOHN DOE'));
      expect(tx.phone, equals('0712345678'));
      expect(tx.balance, equals(5400.0));
      expect(tx.isCustomerPayment, isTrue);
    });

    test('parses customer payment with "Ksh X received from" format', () {
      const body =
          'SDR45TY678 Confirmed. Ksh700.00 received from MARY WANJIKU 0722000111 on 26/11/26 at 4:15 PM. New M-PESA balance is Ksh12,300.00.';
      final dt = DateTime(2026, 11, 26, 16, 15);
      final tx = MpesaParser.parse(
        id: '2',
        address: 'M-PESA',
        body: body,
        date: dt,
      );

      expect(tx, isNotNull);
      expect(tx!.code, equals('SDR45TY678'));
      expect(tx.amount, equals(700.0));
      expect(tx.type, equals(MpesaTransactionType.received));
      expect(tx.party, equals('MARY WANJIKU'));
      expect(tx.phone, equals('0722000111'));
      expect(tx.balance, equals(12300.0));
    });

    test('parses Till / Buy Goods payment', () {
      const body =
          'TF89KL1234 Confirmed. Ksh2,500.00 paid to NAIROBI HARDWARE SUPPLIES on 25/11/26 at 9:00 AM. New M-PESA balance is Ksh9,800.00.';
      final dt = DateTime(2026, 11, 25, 9, 0);
      final tx = MpesaParser.parse(
        id: '3',
        address: 'MPESA',
        body: body,
        date: dt,
      );

      expect(tx, isNotNull);
      expect(tx!.code, equals('TF89KL1234'));
      expect(tx.amount, equals(2500.0));
      expect(tx.type, equals(MpesaTransactionType.paid));
      expect(tx.party, equals('NAIROBI HARDWARE SUPPLIES'));
      expect(tx.balance, equals(9800.0));
    });

    test('parses sent money (business expense)', () {
      const body =
          'PK78UI9012 Confirmed. Ksh3,200.00 sent to PETER KAMAU 0733445566 on 24/11/26 at 1:20 PM. New M-PESA balance is Ksh6,600.00.';
      final dt = DateTime(2026, 11, 24, 13, 20);
      final tx = MpesaParser.parse(
        id: '4',
        address: 'MPESA',
        body: body,
        date: dt,
      );

      expect(tx, isNotNull);
      expect(tx!.code, equals('PK78UI9012'));
      expect(tx.amount, equals(3200.0));
      expect(tx.type, equals(MpesaTransactionType.sent));
      expect(tx.party, contains('PETER KAMAU'));
      expect(tx.balance, equals(6600.0));
    });

    test('ignores non-M-Pesa or personal messages without amount or code', () {
      expect(
        MpesaParser.parse(
          id: '5',
          address: '0712345678',
          body: 'Hello how are you doing today?',
          date: DateTime.now(),
        ),
        isNull,
      );

      expect(
        MpesaParser.parse(
          id: '6',
          address: 'SAFARICOM',
          body: 'Your daily data bundle expires in 1 hour.',
          date: DateTime.now(),
        ),
        isNull,
      );
    });
  });
}
