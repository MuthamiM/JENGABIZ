#!/usr/bin/env python3
r"""
Standalone Zero-Dependency Mock API Server for Duka Ledger
----------------------------------------------------------
Allows Developer A (Android/Mobile) and Frontend Web Developers to start building
immediately WITHOUT installing PostgreSQL, Redis, or Docker!

Usage:
    python backend/mock_server.py
    # or on Windows PowerShell:
    python .\backend\mock_server.py

Port: http://localhost:8000
Full CORS enabled for web frontends, simulators, and mobile devices on LAN.
"""

import json
import uuid
import sys
import os
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from datetime import datetime, timezone, timedelta

# Ensure import of mock_data
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
try:
    from app.mock_data import (
        MOCK_LOCATIONS,
        STARTER_PACKS,
        MOCK_SHOPS,
        MOCK_CUSTOMERS,
        MOCK_PAYMENTS,
        MOCK_PRICE_REPORTS,
        MOCK_NOTICES,
        MOCK_PREORDERS,
    )
except ImportError:
    from backend.app.mock_data import (
        MOCK_LOCATIONS,
        STARTER_PACKS,
        MOCK_SHOPS,
        MOCK_CUSTOMERS,
        MOCK_PAYMENTS,
        MOCK_PRICE_REPORTS,
        MOCK_NOTICES,
        MOCK_PREORDERS,
    )

# In-Memory Mutable State
STATE = {
    "shops": list(MOCK_SHOPS),
    "customers": list(MOCK_CUSTOMERS),
    "payments": list(MOCK_PAYMENTS),
    "notices": list(MOCK_NOTICES),
    "preorders": list(MOCK_PREORDERS),
    "sales": [],
    "custom_items": [],
    "otp_codes": {"+254712345678": "123456", "+254722000111": "123456"}
}

class DukaMockHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Shop-Id, Idempotency-Key")

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def _send_json(self, status_code: int, data: any):
        response_bytes = json.dumps(data, indent=2, default=str).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(response_bytes)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(response_bytes)

    def _read_body_json(self) -> dict:
        content_length = int(self.headers.get("Content-Length", 0))
        if content_length == 0:
            return {}
        raw = self.rfile.read(content_length).decode("utf-8")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {}

    # -------------------------------------------------------------
    # GET Endpoints
    # -------------------------------------------------------------
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        params = parse_qs(parsed.query)

        # Health
        if path == "/health" or path == "":
            return self._send_json(200, {
                "status": "healthy",
                "service": "Duka Ledger Mock API Server",
                "mode": "standalone_mock",
                "endpoints_available": [
                    "POST /auth/request-otp", "POST /auth/verify-otp",
                    "GET /shops/me", "PUT /shops/me", "POST /shops/me/publish",
                    "GET /locations", "GET /catalog/starter-packs", "GET /catalog/items",
                    "GET /credit/customers", "POST /credit/payments",
                    "POST /sales", "POST /sync/push", "GET /sync/pull",
                    "GET /prices/range", "GET /buyer/shops", "POST /buyer/pre-orders",
                    "GET /buyer/notices", "GET /summary/daily"
                ]
            })

        # Master Locations
        if path == "/locations":
            county = params.get("county", [None])[0]
            if county:
                filtered = [l for l in MOCK_LOCATIONS if l["county"].lower() == county.lower()]
                return self._send_json(200, filtered)
            return self._send_json(200, MOCK_LOCATIONS)

        # Starter Packs
        if path == "/catalog/starter-packs":
            profile = params.get("profile", ["duka"])[0]
            items = STARTER_PACKS.get(profile, STARTER_PACKS["duka"])
            return self._send_json(200, {"profile": profile, "items": items})

        # Catalog Items
        if path == "/catalog/items":
            shop_id = params.get("shop_id", [None])[0]
            all_items = list(STARTER_PACKS["duka"]) + list(STARTER_PACKS["mama_mboga"]) + STATE["custom_items"]
            return self._send_json(200, all_items)

        # Shop Profile
        if path == "/shops/me":
            # Return first shop as default logged-in trader
            shop = STATE["shops"][0]
            return self._send_json(200, shop)

        # Credit Ledger - Customers
        if path == "/credit/customers":
            return self._send_json(200, STATE["customers"])

        # Price Comparison
        if path == "/prices/range":
            item_query = params.get("item", ["Sukuma Wiki"])[0]
            for key, val in MOCK_PRICE_REPORTS.items():
                if key.lower() in item_query.lower() or item_query.lower() in key.lower():
                    return self._send_json(200, val)
            # Default response
            return self._send_json(200, {
                "item": item_query,
                "sample_count": 5,
                "status": "ready",
                "median": 50.0,
                "min_price": 40.0,
                "max_price": 60.0,
                "area": "Nairobi",
                "unit": "standard"
            })

        # Buyer Portal - Browse Shops
        if path == "/buyer/shops":
            profile_type = params.get("profile_type", [None])[0]
            county = params.get("county", [None])[0]
            res = STATE["shops"]
            if profile_type:
                res = [s for s in res if s["profile_type"] == profile_type]
            return self._send_json(200, res)

        # Buyer Portal - Community Notices
        if path == "/buyer/notices":
            return self._send_json(200, STATE["notices"])

        # Sync Pull
        if path == "/sync/pull":
            return self._send_json(200, {
                "server_timestamp": datetime.now(timezone.utc).isoformat(),
                "items": STARTER_PACKS["mama_mboga"][:5],
                "customers": STATE["customers"],
                "sales": STATE["sales"][-10:],
                "payments": STATE["payments"][-10:]
            })

        # Daily Summary
        if path == "/summary/daily":
            total_sales = sum(s.get("total", 0) for s in STATE["sales"]) + 8450.0
            total_debt = sum(c.get("current_balance", 0) for c in STATE["customers"])
            return self._send_json(200, {
                "date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "total_sales": total_sales,
                "total_credit_owed": total_debt,
                "credit_collected_today": 1500.0,
                "top_customers": [
                    {"name": c["name"], "balance": c["current_balance"]} for c in STATE["customers"][:3]
                ],
                "low_stock_count": 3,
                "low_stock_items": [
                    {"name": "Sukuma Wiki", "quantity": 4, "low_level": 10},
                    {"name": "Nyanya za Kula", "quantity": 3, "low_level": 8},
                    {"name": "Mafuta Rina 1L", "quantity": 2, "low_level": 5}
                ]
            })

        # Fallback 404
        return self._send_json(404, {"error": "Endpoint not found", "path": path})

    # -------------------------------------------------------------
    # POST Endpoints
    # -------------------------------------------------------------
    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        body = self._read_body_json()

        # Auth: Request OTP
        if path == "/auth/request-otp":
            phone = body.get("phone", "+254712345678")
            code = "123456"
            STATE["otp_codes"][phone] = code
            return self._send_json(200, {
                "message": "Nambari ya uthibitisho (OTP) imetumwa / OTP sent successfully",
                "phone": phone,
                "debug_otp": code
            })

        # Auth: Verify OTP
        if path == "/auth/verify-otp":
            phone = body.get("phone", "")
            code = body.get("otp_code", "")
            if code == "123456" or STATE["otp_codes"].get(phone) == code:
                return self._send_json(200, {
                    "access_token": f"mock_jwt_token_{uuid.uuid4()}",
                    "token_type": "bearer",
                    "user_id": "33333333-3333-3333-3333-333333333301",
                    "phone": phone,
                    "shop_id": STATE["shops"][0]["id"]
                })
            return self._send_json(400, {"detail": "Nambari ya OTP si sahihi (Tumia: 123456)"})

        # Shop: Publish
        if path == "/shops/me/publish":
            STATE["shops"][0]["is_published"] = True
            return self._send_json(200, {
                "message": "Duka limechapishwa hewani kwa wateja / Shop published successfully",
                "shop": STATE["shops"][0]
            })

        # Catalog: Create Item
        if path == "/catalog/items":
            new_item = {
                "id": str(uuid.uuid4()),
                "shop_id": STATE["shops"][0]["id"],
                "name": body.get("name", "New Item"),
                "unit": body.get("unit", "pcs"),
                "buy_price": float(body.get("buy_price", 0)),
                "sell_price": float(body.get("sell_price", 0)),
                "quantity": int(body.get("quantity", 0)),
                "low_stock_level": int(body.get("low_stock_level", 5)),
                "updated_at": datetime.now(timezone.utc).isoformat()
            }
            STATE["custom_items"].append(new_item)
            return self._send_json(201, new_item)

        # Credit: Create Customer
        if path == "/credit/customers":
            new_cust = {
                "id": str(uuid.uuid4()),
                "shop_id": STATE["shops"][0]["id"],
                "name": body.get("name", "Mteja"),
                "phone": body.get("phone", "+254700000000"),
                "credit_limit": float(body.get("credit_limit", 1000.0)),
                "current_balance": float(body.get("current_balance", 0.0)),
                "trust_score": body.get("trust_score", "Normal"),
                "notes": body.get("notes", ""),
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "is_deleted": False
            }
            STATE["customers"].append(new_cust)
            return self._send_json(201, new_cust)

        # Credit: Record Payment (Cash or M-Pesa)
        if path == "/credit/payments":
            cust_id = body.get("customer_id")
            amount = float(body.get("amount", 0))
            method = body.get("method", "cash")
            
            # Find customer and reduce balance
            for cust in STATE["customers"]:
                if cust["id"] == cust_id or str(cust["id"]) == str(cust_id):
                    cust["current_balance"] = max(0.0, cust["current_balance"] - amount)
                    cust["updated_at"] = datetime.now(timezone.utc).isoformat()

            payment = {
                "id": str(uuid.uuid4()),
                "customer_id": cust_id,
                "amount": amount,
                "method": method,
                "mpesa_code": body.get("mpesa_code", f"QHD{uuid.uuid4().hex[:6].upper()}"),
                "created_at": datetime.now(timezone.utc).isoformat()
            }
            STATE["payments"].append(payment)
            return self._send_json(201, payment)

        # Sales: Record Sale
        if path == "/sales":
            sale_total = float(body.get("total", 0.0))
            sale_type = body.get("type", "cash")
            cust_id = body.get("customer_id")

            # If credit, increase balance
            if sale_type == "credit" and cust_id:
                for cust in STATE["customers"]:
                    if cust["id"] == cust_id or str(cust["id"]) == str(cust_id):
                        cust["current_balance"] += sale_total

            sale = {
                "id": body.get("id", str(uuid.uuid4())),
                "shop_id": body.get("shop_id", STATE["shops"][0]["id"]),
                "customer_id": cust_id,
                "type": sale_type,
                "total": sale_total,
                "items": body.get("items", []),
                "created_at": datetime.now(timezone.utc).isoformat()
            }
            STATE["sales"].append(sale)
            return self._send_json(201, sale)

        # Sync: Push
        if path == "/sync/push":
            items_count = len(body.get("items", []))
            sales_count = len(body.get("sales", []))
            return self._send_json(200, {
                "status": "success",
                "processed_items": items_count,
                "processed_sales": sales_count,
                "server_timestamp": datetime.now(timezone.utc).isoformat()
            })

        # Buyer: Pre-Orders
        if path == "/buyer/pre-orders":
            preorder = {
                "id": str(uuid.uuid4()),
                "shop_id": body.get("shop_id", STATE["shops"][0]["id"]),
                "buyer_name": body.get("buyer_name", "Buyer"),
                "buyer_phone": body.get("buyer_phone", "+254700000000"),
                "items_summary": body.get("items_summary", ""),
                "pickup_time": body.get("pickup_time", "Asubuhi 07:30 AM"),
                "status": "pending",
                "created_at": datetime.now(timezone.utc).isoformat()
            }
            STATE["preorders"].append(preorder)
            return self._send_json(201, preorder)

        # Messaging: Reminders
        if path == "/messaging/send-reminder":
            customer_name = body.get("customer_name", "Mteja")
            amount = body.get("amount_owed", 0.0)
            pay_no = body.get("payment_number", STATE["shops"][0]["payment_number"])
            text = f"Habari {customer_name}, kumbukumbu ya deni lako la KSh {amount:.2f}. Lipa kupitia {pay_no}. Asante! Sent via Duka Ledger"
            return self._send_json(200, {
                "status": "dispatched",
                "channel": body.get("channel", "sms"),
                "rendered_text": text
            })

        # Fallback 404
        return self._send_json(404, {"error": "Endpoint not found", "path": path})

    # -------------------------------------------------------------
    # PUT Endpoints
    # -------------------------------------------------------------
    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        body = self._read_body_json()

        if path == "/shops/me":
            for k, v in body.items():
                STATE["shops"][0][k] = v
            STATE["shops"][0]["updated_at"] = datetime.now(timezone.utc).isoformat()
            return self._send_json(200, STATE["shops"][0])

        return self._send_json(404, {"error": "Endpoint not found", "path": path})


def run_mock_server(host="0.0.0.0", port=None):
    if port is None:
        port = int(os.environ.get("PORT", 8085))
    server = HTTPServer((host, port), DukaMockHandler)
    print("=" * 65)
    print("🚀 DUKA LEDGER STANDALONE MOCK API SERVER")
    print("=" * 65)
    print(f"📡 Server running at http://{host}:{port}/ (or http://localhost:{port}/)")
    print("✨ Zero Database Requirements (Pure In-Memory Python Server)")
    print("🔓 CORS enabled for all origins (Mobile simulators & Web frontends)")
    print("Kenya Locations, Starter Packs, Credit Ledger, Sync & Price ranges live!")
    print("=" * 65)
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Mock API Server...")
        server.server_close()

if __name__ == "__main__":
    run_mock_server()
