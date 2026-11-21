import 'dart:convert';
import 'package:http/http.dart' as http;

class ApiClient {
  // Use 10.0.2.2 for Android Emulator, or localhost for iOS simulator / web / desktop
  static const String baseUrl = 'http://10.0.2.2:5005';
  static const String localhostUrl = 'http://localhost:5005';

  final http.Client _client = http.Client();

  String get activeUrl => baseUrl;

  // 1. Request Phone OTP
  Future<Map<String, dynamic>> requestOtp(String phone) async {
    final response = await _client.post(
      Uri.parse('$activeUrl/auth/request-otp'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'phone': phone}),
    );
    return jsonDecode(response.body);
  }

  // 2. Verify OTP
  Future<Map<String, dynamic>> verifyOtp(String phone, String otpCode) async {
    final response = await _client.post(
      Uri.parse('$activeUrl/auth/verify-otp'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'phone': phone, 'otp_code': otpCode}),
    );
    return jsonDecode(response.body);
  }

  // 3. Fetch Master Locations from C# DB
  Future<List<dynamic>> getLocations() async {
    final response = await _client.get(Uri.parse('$activeUrl/locations'));
    if (response.statusCode == 200) {
      return jsonDecode(response.body) as List<dynamic>;
    }
    return [];
  }

  // 4. Fetch Starter Packs for Profile from C# DB
  Future<List<dynamic>> getStarterPacks(String profile) async {
    final response = await _client.get(
      Uri.parse('$activeUrl/catalog/starter-packs?profile=$profile'),
    );
    if (response.statusCode == 200) {
      final data = jsonDecode(response.body);
      return data['items'] as List<dynamic>;
    }
    return [];
  }

  // 5. Fetch Credit Debtors from C# DB
  Future<List<dynamic>> getDebtors({String? shopId}) async {
    String url = '$activeUrl/credit/customers';
    if (shopId != null) url += '?shopId=$shopId';
    final response = await _client.get(Uri.parse(url));
    if (response.statusCode == 200) {
      return jsonDecode(response.body) as List<dynamic>;
    }
    return [];
  }

  // 6. Record Payment (Cash or M-Pesa)
  Future<Map<String, dynamic>> recordPayment(Map<String, dynamic> payment) async {
    final response = await _client.post(
      Uri.parse('$activeUrl/credit/payments'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode(payment),
    );
    return jsonDecode(response.body);
  }

  // 7. Sync Pull from C# DB
  Future<Map<String, dynamic>> syncPull(String shopId, {DateTime? since}) async {
    String url = '$activeUrl/sync/pull?shopId=$shopId';
    if (since != null) url += '&since=${since.toIso8601String()}';
    final response = await _client.get(Uri.parse(url));
    return jsonDecode(response.body);
  }

  // 8. Price Comparison Query from C# DB
  Future<Map<String, dynamic>> getPriceRange(String item) async {
    final response = await _client.get(
      Uri.parse('$activeUrl/prices/range?item=${Uri.encodeComponent(item)}'),
    );
    return jsonDecode(response.body);
  }
}
