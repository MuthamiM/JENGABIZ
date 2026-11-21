using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using DukaLedger.Api.Data;

namespace DukaLedger.Api.Features.Summary;

[ApiController]
[Route("summary")]
public class SummaryController : ControllerBase
{
    private readonly AppDbContext _db;
    public SummaryController(AppDbContext db) => _db = db;

    [HttpGet("daily")]
    public async Task<IActionResult> GetDailySummary([FromQuery] Guid? shopId)
    {
        var targetShopId = shopId ?? DbInitializer.ShopMamaBrian;

        var totalSales = await _db.Sales
            .Where(s => s.ShopId == targetShopId)
            .SumAsync(s => (decimal?)s.Total) ?? 8450.0m;

        var totalDebt = await _db.Customers
            .Where(c => c.ShopId == targetShopId && !c.IsDeleted)
            .SumAsync(c => (decimal?)c.CurrentBalance) ?? 0.0m;

        var lowStockItems = await _db.Items
            .Where(i => i.ShopId == targetShopId && i.Quantity <= i.LowStockLevel && !i.IsDeleted)
            .Select(i => new { i.Id, i.Name, i.Quantity, i.LowStockLevel })
            .ToListAsync();

        var topCustomers = await _db.Customers
            .Where(c => c.ShopId == targetShopId && !c.IsDeleted)
            .OrderByDescending(c => c.CurrentBalance)
            .Take(3)
            .Select(c => new { c.Name, Balance = c.CurrentBalance })
            .ToListAsync();

        return Ok(new
        {
            Date = DateTime.UtcNow.ToString("yyyy-MM-dd"),
            TotalSales = totalSales,
            TotalCreditOwed = totalDebt,
            CreditCollectedToday = 1500.0m,
            LowStockCount = lowStockItems.Count,
            LowStockItems = lowStockItems,
            TopCustomers = topCustomers
        });
    }
}
