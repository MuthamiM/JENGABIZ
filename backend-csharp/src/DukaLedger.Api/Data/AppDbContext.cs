using Microsoft.EntityFrameworkCore;
using DukaLedger.Api.Features.Shop.Models;
using DukaLedger.Api.Features.Catalog.Models;
using DukaLedger.Api.Features.Credit.Models;
using DukaLedger.Api.Features.Sales.Models;
using DukaLedger.Api.Features.Location.Models;
using DukaLedger.Api.Features.Pricing.Models;
using DukaLedger.Api.Features.Buyer.Models;

namespace DukaLedger.Api.Data;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<ShopModel> Shops => Set<ShopModel>();
    public DbSet<ItemModel> Items => Set<ItemModel>();
    public DbSet<CustomerModel> Customers => Set<CustomerModel>();
    public DbSet<PaymentModel> Payments => Set<PaymentModel>();
    public DbSet<SaleModel> Sales => Set<SaleModel>();
    public DbSet<LocationModel> Locations => Set<LocationModel>();
    public DbSet<PriceReportModel> PriceReports => Set<PriceReportModel>();
    public DbSet<NoticeModel> Notices => Set<NoticeModel>();
    public DbSet<PreOrderModel> PreOrders => Set<PreOrderModel>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.Entity<ShopModel>().HasIndex(s => s.OwnerId);
        modelBuilder.Entity<ItemModel>().HasIndex(i => i.ShopId);
        modelBuilder.Entity<CustomerModel>().HasIndex(c => c.ShopId);
        modelBuilder.Entity<SaleModel>().HasIndex(s => s.ShopId);
        modelBuilder.Entity<PriceReportModel>().HasIndex(p => p.ItemName);
        modelBuilder.Entity<NoticeModel>().HasIndex(n => n.LocationId);
        modelBuilder.Entity<PreOrderModel>().HasIndex(p => p.ShopId);
    }
}
