using DukaLedger.Api.Features.Location.Models;
using DukaLedger.Api.Features.Shop.Models;
using DukaLedger.Api.Features.Catalog.Models;
using DukaLedger.Api.Features.Credit.Models;
using DukaLedger.Api.Features.Pricing.Models;
using DukaLedger.Api.Features.Buyer.Models;

namespace DukaLedger.Api.Data;

public static class DbInitializer
{
    // Fixed deterministic GUIDs matching mock data
    public static readonly Guid LocKiberaOlympic = Guid.Parse("11111111-1111-1111-1111-111111111101");
    public static readonly Guid LocKiberaGatwekera = Guid.Parse("11111111-1111-1111-1111-111111111102");
    public static readonly Guid LocKawangware = Guid.Parse("11111111-1111-1111-1111-111111111103");
    public static readonly Guid LocWestlands = Guid.Parse("11111111-1111-1111-1111-111111111104");
    public static readonly Guid LocEastleigh = Guid.Parse("11111111-1111-1111-1111-111111111105");
    public static readonly Guid LocThika = Guid.Parse("11111111-1111-1111-1111-111111111106");
    public static readonly Guid LocRuiru = Guid.Parse("11111111-1111-1111-1111-111111111107");
    public static readonly Guid LocMombasaNyali = Guid.Parse("11111111-1111-1111-1111-111111111108");
    public static readonly Guid LocNakuru = Guid.Parse("11111111-1111-1111-1111-111111111109");
    public static readonly Guid LocKisumu = Guid.Parse("11111111-1111-1111-1111-111111111110");

    public static readonly Guid ShopMamaBrian = Guid.Parse("22222222-2222-2222-2222-222222222201");
    public static readonly Guid ShopKamauDuka = Guid.Parse("22222222-2222-2222-2222-222222222202");
    public static readonly Guid ShopBaraka = Guid.Parse("22222222-2222-2222-2222-222222222203");

    public static void Initialize(AppDbContext context)
    {
        // Ensure Database is Created
        context.Database.EnsureCreated();

        // Check if database is already seeded
        if (context.Locations.Any())
        {
            return; // DB already seeded
        }

        // 1. Seed Locations
        var locations = new[]
        {
            new LocationModel { Id = LocKiberaOlympic, County = "Nairobi", Area = "Kibera", Estate = "Olympic" },
            new LocationModel { Id = LocKiberaGatwekera, County = "Nairobi", Area = "Kibera", Estate = "Gatwekera" },
            new LocationModel { Id = LocKawangware, County = "Nairobi", Area = "Kawangware", Estate = "Stage 2" },
            new LocationModel { Id = LocWestlands, County = "Nairobi", Area = "Westlands", Estate = "Mpaka Road" },
            new LocationModel { Id = LocEastleigh, County = "Nairobi", Area = "Eastleigh", Estate = "12th Street" },
            new LocationModel { Id = LocThika, County = "Kiambu", Area = "Thika", Estate = "Section 9" },
            new LocationModel { Id = LocRuiru, County = "Kiambu", Area = "Ruiru", Estate = "Kimbo" },
            new LocationModel { Id = LocMombasaNyali, County = "Mombasa", Area = "Nyali", Estate = "Links Road" },
            new LocationModel { Id = LocNakuru, County = "Nakuru", Area = "Free Area", Estate = "Section 58" },
            new LocationModel { Id = LocKisumu, County = "Kisumu", Area = "Kondele", Estate = "Manyatta" }
        };
        context.Locations.AddRange(locations);
        context.SaveChanges();

        // 2. Seed Shops
        var shops = new[]
        {
            new ShopModel
            {
                Id = ShopMamaBrian,
                OwnerId = Guid.Parse("33333333-3333-3333-3333-333333333301"),
                Name = "Mama Brian Fresh Mboga",
                ProfileType = "mama_mboga",
                PaymentNumber = "Till: 894521",
                LocationId = LocKiberaOlympic,
                Language = "sw",
                IsPublished = true,
                Phone = "+254712345678",
                Whatsapp = "+254712345678",
                OpeningHours = "06:00 AM - 08:30 PM",
                PhotoUrl = "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80",
                Description = "Mboga fresh kutoka shambani kila asubuhi. Nyanya, vitunguu, sukuma na spinach safi.",
                UpdatedAt = DateTime.UtcNow
            },
            new ShopModel
            {
                Id = ShopKamauDuka,
                OwnerId = Guid.Parse("33333333-3333-3333-3333-333333333302"),
                Name = "Kamau Retail Duka & Wholesale",
                ProfileType = "duka",
                PaymentNumber = "Paybill: 247247 Acc: 0722000111",
                LocationId = LocKawangware,
                Language = "sw",
                IsPublished = true,
                Phone = "+254722000111",
                Whatsapp = "+254722000111",
                OpeningHours = "06:30 AM - 10:00 PM",
                PhotoUrl = "https://images.unsplash.com/photo-1604719312566-8912e9227c6a?auto=format&fit=crop&w=400&q=80",
                Description = "Unga wa sembe, sukari, mafuta ya kupikia, sabuni na vocha za simu kwa bei nafuu.",
                UpdatedAt = DateTime.UtcNow
            },
            new ShopModel
            {
                Id = ShopBaraka,
                OwnerId = Guid.Parse("33333333-3333-3333-3333-333333333303"),
                Name = "Baraka Groceries & Green Stalls",
                ProfileType = "mama_mboga",
                PaymentNumber = "Till: 562190",
                LocationId = LocEastleigh,
                Language = "en",
                IsPublished = true,
                Phone = "+254733445566",
                Whatsapp = "+254733445566",
                OpeningHours = "07:00 AM - 09:00 PM",
                PhotoUrl = "https://images.unsplash.com/photo-1573246123716-6b1782bfc499?auto=format&fit=crop&w=400&q=80",
                Description = "Fresh fruits, vegetables, sweet bananas and avocados direct from Murang'a.",
                UpdatedAt = DateTime.UtcNow
            }
        };
        context.Shops.AddRange(shops);
        context.SaveChanges();

        // 3. Seed Catalog Items (Mama Mboga for Shop 1, Duka for Shop 2)
        var items = new List<ItemModel>
        {
            // Mama Mboga Starter Pack
            new ItemModel { ShopId = ShopMamaBrian, Name = "Sukuma Wiki (Fungu Safi)", Unit = "heaps (mafungu)", BuyPrice = 12m, SellPrice = 20m, Quantity = 50, LowStockLevel = 10, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Spinach ya Kienyeji", Unit = "heaps (mafungu)", BuyPrice = 15m, SellPrice = 25m, Quantity = 35, LowStockLevel = 8, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Nyanya za Kula (Fungu 4pcs)", Unit = "heaps (mafungu)", BuyPrice = 30m, SellPrice = 50m, Quantity = 40, LowStockLevel = 8, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Nyanya za Kupima (1 Kilo)", Unit = "kg", BuyPrice = 70m, SellPrice = 95m, Quantity = 25, LowStockLevel = 5, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Vitunguu Maji (Red Onions 1kg)", Unit = "kg", BuyPrice = 85m, SellPrice = 110m, Quantity = 30, LowStockLevel = 5, IsPerishable = false },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Vitunguu Fungu (3pcs)", Unit = "heaps (mafungu)", BuyPrice = 20m, SellPrice = 30m, Quantity = 45, LowStockLevel = 10, IsPerishable = false },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Viazi Waru (2kg)", Unit = "heaps (mafungu)", BuyPrice = 100m, SellPrice = 140m, Quantity = 20, LowStockLevel = 4, IsPerishable = false },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Karoti Safi", Unit = "heaps (mafungu)", BuyPrice = 25m, SellPrice = 40m, Quantity = 25, LowStockLevel = 5, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Dhania Fresh", Unit = "bunches (masuke)", BuyPrice = 5m, SellPrice = 10m, Quantity = 60, LowStockLevel = 15, IsPerishable = true },
            new ItemModel { ShopId = ShopMamaBrian, Name = "Parachichi Safi (Avocado)", Unit = "piece", BuyPrice = 20m, SellPrice = 35m, Quantity = 35, LowStockLevel = 8, IsPerishable = true },

            // Duka Starter Pack
            new ItemModel { ShopId = ShopKamauDuka, Name = "Unga wa Ugali (Jogoo 2kg)", Unit = "packet", BuyPrice = 145m, SellPrice = 165m, Quantity = 24, LowStockLevel = 5 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Sukari Kabras (1kg)", Unit = "kg", BuyPrice = 135m, SellPrice = 150m, Quantity = 30, LowStockLevel = 6 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Mafuta ya Kupikia (Rina 1L)", Unit = "litre", BuyPrice = 220m, SellPrice = 245m, Quantity = 15, LowStockLevel = 3 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Chai Ketepa (100g)", Unit = "packet", BuyPrice = 48m, SellPrice = 60m, Quantity = 25, LowStockLevel = 5 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Maziwa Mala (Brookside 500ml)", Unit = "packet", BuyPrice = 55m, SellPrice = 65m, Quantity = 20, LowStockLevel = 5 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Mkate Broadways (400g)", Unit = "loaf", BuyPrice = 56m, SellPrice = 65m, Quantity = 15, LowStockLevel = 4 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Sabuni ya Kipande (Jamaa Bar)", Unit = "bar", BuyPrice = 130m, SellPrice = 150m, Quantity = 16, LowStockLevel = 4 },
            new ItemModel { ShopId = ShopKamauDuka, Name = "Kiberiti (Rhino Matchbox)", Unit = "box", BuyPrice = 3.5m, SellPrice = 5m, Quantity = 50, LowStockLevel = 10 }
        };
        context.Items.AddRange(items);
        context.SaveChanges();

        // 4. Seed Customers & Debtors
        var cust1Id = Guid.Parse("44444444-4444-4444-4444-444444444401");
        var cust2Id = Guid.Parse("44444444-4444-4444-4444-444444444402");
        var cust3Id = Guid.Parse("44444444-4444-4444-4444-444444444403");
        var cust4Id = Guid.Parse("44444444-4444-4444-4444-444444444404");

        var customers = new[]
        {
            new CustomerModel
            {
                Id = cust1Id,
                ShopId = ShopMamaBrian,
                Name = "Mama Brian (Jirani)",
                Phone = "+254712345678",
                CreditLimit = 3000m,
                CurrentBalance = 1450m,
                TrustScore = "Good",
                Notes = "Hulipa kila mwisho wa mwezi baada ya mshahara"
            },
            new CustomerModel
            {
                Id = cust2Id,
                ShopId = ShopMamaBrian,
                Name = "John Kamau (Fundi)",
                Phone = "+254722000111",
                CreditLimit = 1500m,
                CurrentBalance = 820m,
                TrustScore = "Normal",
                Notes = "Hulipa kidogo kidogo kila wiki"
            },
            new CustomerModel
            {
                Id = cust3Id,
                ShopId = ShopMamaBrian,
                Name = "Baba Otis",
                Phone = "+254733445566",
                CreditLimit = 2000m,
                CurrentBalance = 2300m,
                TrustScore = "Risky",
                Notes = "Amepitisha kikomo, msipatie deni mpya kabla hajalipa"
            },
            new CustomerModel
            {
                Id = cust4Id,
                ShopId = ShopMamaBrian,
                Name = "Mwalimu Mwangi",
                Phone = "+254701234567",
                CreditLimit = 5000m,
                CurrentBalance = 0m,
                TrustScore = "Good",
                Notes = "Mteja mwaminifu sana, hana deni"
            }
        };
        context.Customers.AddRange(customers);
        context.SaveChanges();

        // 5. Seed Payments
        var payments = new[]
        {
            new PaymentModel
            {
                CustomerId = cust2Id,
                Amount = 500m,
                Method = "mpesa",
                MpesaCode = "QHD782KSL9",
                RawSms = "QHD782KSL9 Confirmed. You have received Ksh 500.00 from JOHN KAMAU 0722000111 on 21/11/2026 at 10:14 AM. New M-PESA balance is Ksh 12,450.00."
            },
            new PaymentModel
            {
                CustomerId = cust1Id,
                Amount = 1000m,
                Method = "cash"
            }
        };
        context.Payments.AddRange(payments);
        context.SaveChanges();

        // 6. Seed Price Reports
        var priceReports = new[]
        {
            new PriceReportModel { ItemName = "Sukuma Wiki", Area = "Kibera", MedianPrice = 20m, MinPrice = 15m, MaxPrice = 25m, SampleCount = 8, Unit = "heaps" },
            new PriceReportModel { ItemName = "Nyanya", Area = "Kibera", MedianPrice = 90m, MinPrice = 75m, MaxPrice = 110m, SampleCount = 12, Unit = "kg" },
            new PriceReportModel { ItemName = "Vitunguu", Area = "Kibera", MedianPrice = 105m, MinPrice = 90m, MaxPrice = 120m, SampleCount = 9, Unit = "kg" },
            new PriceReportModel { ItemName = "Unga Jogoo", Area = "Kawangware", MedianPrice = 165m, MinPrice = 155m, MaxPrice = 175m, SampleCount = 15, Unit = "packet" },
            new PriceReportModel { ItemName = "Mafuta Rina", Area = "Kawangware", MedianPrice = 245m, MinPrice = 230m, MaxPrice = 260m, SampleCount = 10, Unit = "litre" }
        };
        context.PriceReports.AddRange(priceReports);
        context.SaveChanges();

        // 7. Seed Community Notices
        var notices = new[]
        {
            new NoticeModel
            {
                LocationId = LocKiberaOlympic,
                Title = "Ilani ya Ukatizaji wa Maji (Water Outage)",
                Message = "Nairobi Water inawajulisha wakazi wa Olympic kwamba hakutakuwa na maji kesho Jumatano kuanzia saa mbili asubuhi kwa matengenezo ya mabomba.",
                Category = "water_outage"
            },
            new NoticeModel
            {
                LocationId = LocKiberaOlympic,
                Title = "Soko la Mboga na Matunda (Market Day)",
                Message = "Wakulima kutoka Kinangop wataleta viazi na kabichi safi kwa wingi siku ya Ijumaa asubuhi kwa bei ya shambani.",
                Category = "market_day"
            }
        };
        context.Notices.AddRange(notices);
        context.SaveChanges();

        // 8. Seed Pre-Orders
        var preorders = new[]
        {
            new PreOrderModel
            {
                ShopId = ShopMamaBrian,
                BuyerName = "Auntie Rose",
                BuyerPhone = "+254722889900",
                ItemsSummary = "Kilo 2 za Nyanya ngumu, Vitunguu mafungu 3, na Sukuma wiki mafungu 4 ya kuchambuliwa asubuhi.",
                PickupTime = "Asubuhi (07:30 AM)",
                Status = "confirmed"
            }
        };
        context.PreOrders.AddRange(preorders);
        context.SaveChanges();
    }
}
