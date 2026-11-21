using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using DukaLedger.Api.Data;
using DukaLedger.Api.Features.Shop.Models;

namespace DukaLedger.Api.Features.Shop;

[ApiController]
[Route("shops")]
public class ShopController : ControllerBase
{
    private readonly AppDbContext _db;
    public ShopController(AppDbContext db) => _db = db;

    [HttpGet("me")]
    public async Task<IActionResult> GetMyShop([FromHeader(Name = "X-Shop-Id")] Guid? shopId)
    {
        var targetId = shopId ?? DbInitializer.ShopMamaBrian;
        var shop = await _db.Shops.FirstOrDefaultAsync(s => s.Id == targetId && !s.IsDeleted);
        if (shop == null)
        {
            shop = await _db.Shops.FirstOrDefaultAsync();
        }
        if (shop == null) return NotFound("Duka halijapatikana");
        return Ok(shop);
    }

    [HttpPut("me")]
    public async Task<IActionResult> UpdateMyShop([FromBody] ShopModel update, [FromHeader(Name = "X-Shop-Id")] Guid? shopId)
    {
        var targetId = shopId ?? DbInitializer.ShopMamaBrian;
        var shop = await _db.Shops.FirstOrDefaultAsync(s => s.Id == targetId);
        if (shop == null) return NotFound("Duka halijapatikana");

        if (!string.IsNullOrEmpty(update.Name)) shop.Name = update.Name;
        if (!string.IsNullOrEmpty(update.ProfileType)) shop.ProfileType = update.ProfileType;
        if (!string.IsNullOrEmpty(update.PaymentNumber)) shop.PaymentNumber = update.PaymentNumber;
        if (!string.IsNullOrEmpty(update.Language)) shop.Language = update.Language;
        if (!string.IsNullOrEmpty(update.OpeningHours)) shop.OpeningHours = update.OpeningHours;

        shop.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();
        return Ok(shop);
    }

    [HttpPost("me/publish")]
    public async Task<IActionResult> PublishShop([FromHeader(Name = "X-Shop-Id")] Guid? shopId)
    {
        var targetId = shopId ?? DbInitializer.ShopMamaBrian;
        var shop = await _db.Shops.FirstOrDefaultAsync(s => s.Id == targetId);
        if (shop == null) return NotFound();
        shop.IsPublished = true;
        shop.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();
        return Ok(shop);
    }
}
