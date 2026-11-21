namespace DukaLedger.Api.Features.Shop.Models;

public class ShopModel
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid OwnerId { get; set; } = Guid.NewGuid();
    public string Name { get; set; } = string.Empty;
    public string ProfileType { get; set; } = "duka"; // duka or mama_mboga
    public string? PaymentNumber { get; set; }
    public Guid? LocationId { get; set; }
    public string Language { get; set; } = "sw";
    public bool IsPublished { get; set; } = false;
    public string? Phone { get; set; }
    public string? Whatsapp { get; set; }
    public string? OpeningHours { get; set; } = "06:00 AM - 09:00 PM";
    public string? PhotoUrl { get; set; }
    public string? Description { get; set; }
    public bool IsDeleted { get; set; } = false;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}
