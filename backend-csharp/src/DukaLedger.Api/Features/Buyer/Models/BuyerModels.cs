namespace DukaLedger.Api.Features.Buyer.Models;

public class NoticeModel
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid LocationId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string Category { get; set; } = "general"; // water_outage, market_day, general
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class PreOrderModel
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ShopId { get; set; }
    public string BuyerName { get; set; } = string.Empty;
    public string BuyerPhone { get; set; } = string.Empty;
    public string ItemsSummary { get; set; } = string.Empty;
    public string PickupTime { get; set; } = "Asubuhi 07:30 AM";
    public string Status { get; set; } = "pending"; // pending, confirmed, completed
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
