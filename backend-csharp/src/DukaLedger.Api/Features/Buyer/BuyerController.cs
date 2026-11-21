using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using DukaLedger.Api.Data;
using DukaLedger.Api.Features.Buyer.Models;

namespace DukaLedger.Api.Features.Buyer;

[ApiController]
[Route("buyer")]
public class BuyerController : ControllerBase
{
    private readonly AppDbContext _db;
    public BuyerController(AppDbContext db) => _db = db;

    [HttpGet("shops")]
    public async Task<IActionResult> GetShops([FromQuery] string? profileType)
    {
        var query = _db.Shops.Where(s => s.IsPublished && !s.IsDeleted);
        if (!string.IsNullOrEmpty(profileType))
        {
            query = query.Where(s => s.ProfileType == profileType);
        }
        return Ok(await query.ToListAsync());
    }

    [HttpGet("notices")]
    public async Task<IActionResult> GetNotices()
    {
        return Ok(await _db.Notices.OrderByDescending(n => n.CreatedAt).ToListAsync());
    }

    [HttpPost("pre-orders")]
    public async Task<IActionResult> CreatePreOrder([FromBody] PreOrderModel preOrder)
    {
        preOrder.CreatedAt = DateTime.UtcNow;
        _db.PreOrders.Add(preOrder);
        await _db.SaveChangesAsync();
        return Created($"/buyer/pre-orders/{preOrder.Id}", preOrder);
    }
}
