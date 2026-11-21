"""
Comprehensive Mock Data for Duka Ledger
Covers:
- Master Location hierarchy (Counties, Areas, Estates)
- Starter packs for Duka and Mama Mboga profiles with conversions
- Sample Shops (Duka and Mama Mboga)
- Sample Catalog items
- Sample Customers & Debtors with trust scores
- Sample Sales and M-Pesa payments (with raw SMS matching samples)
- Anonymous Price Comparison data (min 3 shops requirement)
- Community Notices (water, market day) and Buyer Pre-Orders
"""

import uuid
from datetime import datetime, timezone, timedelta
from typing import Dict, Any, List

# Master Locations (Counties -> Areas -> Estates)
MOCK_LOCATIONS = [
    {
        "id": "11111111-1111-1111-1111-111111111101",
        "county": "Nairobi",
        "area": "Kibera",
        "estate": "Olympic"
    },
    {
        "id": "11111111-1111-1111-1111-111111111102",
        "county": "Nairobi",
        "area": "Kibera",
        "estate": "Gatwekera"
    },
    {
        "id": "11111111-1111-1111-1111-111111111103",
        "county": "Nairobi",
        "area": "Kawangware",
        "estate": "Stage 2"
    },
    {
        "id": "11111111-1111-1111-1111-111111111104",
        "county": "Nairobi",
        "area": "Westlands",
        "estate": "Mpaka Road"
    },
    {
        "id": "11111111-1111-1111-1111-111111111105",
        "county": "Nairobi",
        "area": "Eastleigh",
        "estate": "12th Street"
    },
    {
        "id": "11111111-1111-1111-1111-111111111106",
        "county": "Kiambu",
        "area": "Thika",
        "estate": "Section 9"
    },
    {
        "id": "11111111-1111-1111-1111-111111111107",
        "county": "Kiambu",
        "area": "Ruiru",
        "estate": "Kimbo"
    },
    {
        "id": "11111111-1111-1111-1111-111111111108",
        "county": "Mombasa",
        "area": "Nyali",
        "estate": "Links Road"
    },
    {
        "id": "11111111-1111-1111-1111-111111111109",
        "county": "Nakuru",
        "area": "Free Area",
        "estate": "Section 58"
    },
    {
        "id": "11111111-1111-1111-1111-111111111110",
        "county": "Kisumu",
        "area": "Kondele",
        "estate": "Manyatta"
    }
]

# Starter Packs per Profile
STARTER_PACKS = {
    "duka": [
        {"name": "Unga wa Ugali (Jogoo 2kg)", "unit": "packet", "buy_price": 145.0, "sell_price": 165.0, "quantity": 24, "low_stock_level": 5},
        {"name": "Unga wa Ngano (Exe 2kg)", "unit": "packet", "buy_price": 170.0, "sell_price": 190.0, "quantity": 18, "low_stock_level": 4},
        {"name": "Sukari Kabras (1kg)", "unit": "kg", "buy_price": 135.0, "sell_price": 150.0, "quantity": 30, "low_stock_level": 6},
        {"name": "Mafuta ya Kupikia (Rina 1L)", "unit": "litre", "buy_price": 220.0, "sell_price": 245.0, "quantity": 15, "low_stock_level": 3},
        {"name": "Mafuta ya Kupikia (Pima 500ml)", "unit": "cups (vikombe)", "buy_price": 85.0, "sell_price": 100.0, "quantity": 20, "low_stock_level": 5},
        {"name": "Chai Ketepa (100g)", "unit": "packet", "buy_price": 48.0, "sell_price": 60.0, "quantity": 25, "low_stock_level": 5},
        {"name": "Maziwa Mala (Brookside 500ml)", "unit": "packet", "buy_price": 55.0, "sell_price": 65.0, "quantity": 20, "low_stock_level": 5},
        {"name": "Maziwa Safi (Ilara 500ml)", "unit": "packet", "buy_price": 50.0, "sell_price": 60.0, "quantity": 25, "low_stock_level": 6},
        {"name": "Chumvi Kensalt (1kg)", "unit": "packet", "buy_price": 28.0, "sell_price": 35.0, "quantity": 40, "low_stock_level": 10},
        {"name": "Mkate Broadways (400g)", "unit": "loaf", "buy_price": 56.0, "sell_price": 65.0, "quantity": 15, "low_stock_level": 4},
        {"name": "Sabuni ya Kipande (Jamaa Bar)", "unit": "bar", "buy_price": 130.0, "sell_price": 150.0, "quantity": 16, "low_stock_level": 4},
        {"name": "Sabuni ya Poda (Omo 200g)", "unit": "sachet", "buy_price": 45.0, "sell_price": 55.0, "quantity": 30, "low_stock_level": 8},
        {"name": "Kiberiti (Rhino Matchbox)", "unit": "box", "buy_price": 3.5, "sell_price": 5.0, "quantity": 50, "low_stock_level": 10},
        {"name": "Royco Mchuzi Mix (Beef 200g)", "unit": "tin", "buy_price": 95.0, "sell_price": 115.0, "quantity": 12, "low_stock_level": 3}
    ],
    "mama_mboga": [
        {"name": "Sukuma Wiki (Fungu Safi)", "unit": "heaps (mafungu)", "buy_price": 12.0, "sell_price": 20.0, "quantity": 50, "low_stock_level": 10, "is_perishable": True},
        {"name": "Spinach ya Kienyeji", "unit": "heaps (mafungu)", "buy_price": 15.0, "sell_price": 25.0, "quantity": 35, "low_stock_level": 8, "is_perishable": True},
        {"name": "Nyanya za Kula (Fungu 4pcs)", "unit": "heaps (mafungu)", "buy_price": 30.0, "sell_price": 50.0, "quantity": 40, "low_stock_level": 8, "is_perishable": True},
        {"name": "Nyanya za Kupima (1 Kilo)", "unit": "kg", "buy_price": 70.0, "sell_price": 95.0, "quantity": 25, "low_stock_level": 5, "is_perishable": True},
        {"name": "Vitunguu Maji (Red Onions)", "unit": "kg", "buy_price": 85.0, "sell_price": 110.0, "quantity": 30, "low_stock_level": 5, "is_perishable": False},
        {"name": "Vitunguu Fungu (3pcs)", "unit": "heaps (mafungu)", "buy_price": 20.0, "sell_price": 30.0, "quantity": 45, "low_stock_level": 10, "is_perishable": False},
        {"name": "Viazi Waru (Irish Potatoes 2kg)", "unit": "heaps (mafungu)", "buy_price": 100.0, "sell_price": 140.0, "quantity": 20, "low_stock_level": 4, "is_perishable": False},
        {"name": "Karoti Safi (Carrots)", "unit": "heaps (mafungu)", "buy_price": 25.0, "sell_price": 40.0, "quantity": 25, "low_stock_level": 5, "is_perishable": True},
        {"name": "Dhania Fresh (Coriander)", "unit": "bunches (masuke)", "buy_price": 5.0, "sell_price": 10.0, "quantity": 60, "low_stock_level": 15, "is_perishable": True},
        {"name": "Pilipili Hoho (Green Capsicum)", "unit": "heaps (mafungu)", "buy_price": 20.0, "sell_price": 35.0, "quantity": 25, "low_stock_level": 5, "is_perishable": True},
        {"name": "Ndizi Mbivu (Ripe Bananas)", "unit": "heaps (mafungu)", "buy_price": 30.0, "sell_price": 50.0, "quantity": 30, "low_stock_level": 6, "is_perishable": True},
        {"name": "Parachichi Safi (Avocado)", "unit": "piece", "buy_price": 20.0, "sell_price": 35.0, "quantity": 35, "low_stock_level": 8, "is_perishable": True},
        {"name": "Ndimu (Lemons 3pcs)", "unit": "heaps (mafungu)", "buy_price": 10.0, "sell_price": 20.0, "quantity": 30, "low_stock_level": 5, "is_perishable": False}
    ]
}

# Sample Shops
MOCK_SHOPS = [
    {
        "id": "22222222-2222-2222-2222-222222222201",
        "owner_id": "33333333-3333-3333-3333-333333333301",
        "name": "Mama Brian Fresh Mboga",
        "profile_type": "mama_mboga",
        "payment_number": "Till: 894521",
        "location_id": "11111111-1111-1111-1111-111111111101",
        "language": "sw",
        "is_published": True,
        "phone": "+254712345678",
        "whatsapp": "+254712345678",
        "opening_hours": "06:00 AM - 08:30 PM",
        "photo_url": "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80",
        "description": "Mboga fresh kutoka shambani kila asubuhi. Nyanya, vitunguu, sukuma, spinach na matunda tamu.",
        "updated_at": datetime.now(timezone.utc).isoformat()
    },
    {
        "id": "22222222-2222-2222-2222-222222222202",
        "owner_id": "33333333-3333-3333-3333-333333333302",
        "name": "Kamau Retail Duka & Wholesale",
        "profile_type": "duka",
        "payment_number": "Paybill: 247247 Acc: 0722000111",
        "location_id": "11111111-1111-1111-1111-111111111103",
        "language": "sw",
        "is_published": True,
        "phone": "+254722000111",
        "whatsapp": "+254722000111",
        "opening_hours": "06:30 AM - 10:00 PM",
        "photo_url": "https://images.unsplash.com/photo-1604719312566-8912e9227c6a?auto=format&fit=crop&w=400&q=80",
        "description": "Bidhaa zote za duka kwa bei nafuu: unga wa sembe, sukari, mafuta, sabuni na vocha za simu.",
        "updated_at": datetime.now(timezone.utc).isoformat()
    },
    {
        "id": "22222222-2222-2222-2222-222222222203",
        "owner_id": "33333333-3333-3333-3333-333333333303",
        "name": "Baraka Groceries & Green Stalls",
        "profile_type": "mama_mboga",
        "payment_number": "Till: 562190",
        "location_id": "11111111-1111-1111-1111-111111111105",
        "language": "en",
        "is_published": True,
        "phone": "+254733445566",
        "whatsapp": "+254733445566",
        "opening_hours": "07:00 AM - 09:00 PM",
        "photo_url": "https://images.unsplash.com/photo-1573246123716-6b1782bfc499?auto=format&fit=crop&w=400&q=80",
        "description": "Fresh produce daily, sweet bananas, avocados, and fresh greens from Murang'a.",
        "updated_at": datetime.now(timezone.utc).isoformat()
    }
]

# Sample Customers (Credit Ledger) for Shop 1 (Mama Brian)
MOCK_CUSTOMERS = [
    {
        "id": "44444444-4444-4444-4444-444444444401",
        "shop_id": "22222222-2222-2222-2222-222222222201",
        "name": "Mama Brian (Jirani)",
        "phone": "+254712345678",
        "credit_limit": 3000.0,
        "current_balance": 1450.0,
        "trust_score": "Good",
        "notes": "Hulipa kila mwisho wa mwezi baada ya mshahara",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "is_deleted": False
    },
    {
        "id": "44444444-4444-4444-4444-444444444402",
        "shop_id": "22222222-2222-2222-2222-222222222201",
        "name": "John Kamau (Fundi)",
        "phone": "+254722000111",
        "credit_limit": 1500.0,
        "current_balance": 820.0,
        "trust_score": "Normal",
        "notes": "Hulipa kidogo kidogo kwa wiki",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "is_deleted": False
    },
    {
        "id": "44444444-4444-4444-4444-444444444403",
        "shop_id": "22222222-2222-2222-2222-222222222201",
        "name": "Baba Otis",
        "phone": "+254733445566",
        "credit_limit": 2000.0,
        "current_balance": 2300.0,  # Exceeded limit
        "trust_score": "Risky",
        "notes": "Amepitisha kikomo, msipatie deni mpya kabla hajalipa",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "is_deleted": False
    },
    {
        "id": "44444444-4444-4444-4444-444444444404",
        "shop_id": "22222222-2222-2222-2222-222222222201",
        "name": "Mwalimu Mwangi",
        "phone": "+254701234567",
        "credit_limit": 5000.0,
        "current_balance": 0.0,
        "trust_score": "Good",
        "notes": "Ameshamaliza deni lote la wiki hii",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "is_deleted": False
    }
]

# Sample Payments with M-Pesa SMS simulation
MOCK_PAYMENTS = [
    {
        "id": "55555555-5555-5555-5555-555555555501",
        "customer_id": "44444444-4444-4444-4444-444444444402",
        "amount": 500.0,
        "method": "mpesa",
        "mpesa_code": "QHD782KSL9",
        "raw_sms": "QHD782KSL9 Confirmed. You have received Ksh 500.00 from JOHN KAMAU 0722000111 on 21/11/2026 at 10:14 AM. New M-PESA balance is Ksh 12,450.00.",
        "created_at": (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    },
    {
        "id": "55555555-5555-5555-5555-555555555502",
        "customer_id": "44444444-4444-4444-4444-444444444401",
        "amount": 1000.0,
        "method": "cash",
        "mpesa_code": None,
        "raw_sms": None,
        "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    }
]

# Anonymous Price Comparison Benchmark Data (across Kibera/Olympic & Kawangware)
MOCK_PRICE_REPORTS = {
    "Sukuma Wiki": {
        "item": "Sukuma Wiki (Fungu)",
        "sample_count": 8,
        "status": "ready",
        "median": 20.0,
        "min_price": 15.0,
        "max_price": 25.0,
        "area": "Kibera",
        "unit": "heaps"
    },
    "Nyanya": {
        "item": "Nyanya Safi (1 Kilo)",
        "sample_count": 12,
        "status": "ready",
        "median": 90.0,
        "min_price": 75.0,
        "max_price": 110.0,
        "area": "Kibera",
        "unit": "kg"
    },
    "Vitunguu": {
        "item": "Vitunguu Maji (1 Kilo)",
        "sample_count": 9,
        "status": "ready",
        "median": 105.0,
        "min_price": 90.0,
        "max_price": 120.0,
        "area": "Kibera",
        "unit": "kg"
    },
    "Unga Jogoo": {
        "item": "Unga wa Ugali (Jogoo 2kg)",
        "sample_count": 15,
        "status": "ready",
        "median": 165.0,
        "min_price": 155.0,
        "max_price": 175.0,
        "area": "Kawangware",
        "unit": "packet"
    },
    "Mafuta Rina": {
        "item": "Mafuta ya Kupikia (Rina 1L)",
        "sample_count": 10,
        "status": "ready",
        "median": 245.0,
        "min_price": 230.0,
        "max_price": 260.0,
        "area": "Kawangware",
        "unit": "litre"
    }
}

# Community Notice Board
MOCK_NOTICES = [
    {
        "id": "66666666-6666-6666-6666-666666666601",
        "location_id": "11111111-1111-1111-1111-111111111101",
        "title": "Ilani ya Ukatizaji wa Maji (Water Outage)",
        "message": "Nairobi Water inawajulisha wakazi wa Olympic kwamba hakutakuwa na maji kesho Jumatano kuanzia saa mbili asubuhi hadi saa kumi jioni kwa sababu ya kurekebisha mabomba.",
        "category": "water_outage",
        "created_at": datetime.now(timezone.utc).isoformat()
    },
    {
        "id": "66666666-6666-6666-6666-666666666602",
        "location_id": "11111111-1111-1111-1111-111111111101",
        "title": "Soko la Mboga na Matunda (Market Day)",
        "message": "Wakulima kutoka Kinangop wataleta viazi na kabichi safi kwa wingi siku ya Ijumaa asubuhi kwa bei ya shambani.",
        "category": "market_day",
        "created_at": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    }
]

# Buyer Pre-Orders (for Mama Mboga next-morning basket)
MOCK_PREORDERS = [
    {
        "id": "77777777-7777-7777-7777-777777777701",
        "shop_id": "22222222-2222-2222-2222-222222222201",
        "buyer_name": "Auntie Rose",
        "buyer_phone": "+254722889900",
        "items_summary": "Kilo 2 za Nyanya ngumu, Vitunguu mafungu 3, na Sukuma wiki mafungu 4 ya kuchambuliwa asubuhi.",
        "pickup_time": "Asubuhi (07:30 AM)",
        "status": "confirmed",
        "created_at": datetime.now(timezone.utc).isoformat()
    }
]
