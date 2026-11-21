namespace DukaLedger.Api.Features.Pricing.Models;

public class PriceReportModel
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string ItemName { get; set; } = string.Empty;
    public string Area { get; set; } = string.Empty;
    public decimal MedianPrice { get; set; }
    public decimal MinPrice { get; set; }
    public decimal MaxPrice { get; set; }
    public int SampleCount { get; set; } = 3;
    public string Unit { get; set; } = "pcs";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
