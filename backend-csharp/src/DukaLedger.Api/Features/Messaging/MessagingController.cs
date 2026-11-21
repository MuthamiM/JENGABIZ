using Microsoft.AspNetCore.Mvc;

namespace DukaLedger.Api.Features.Messaging;

public class ReminderRequestDto
{
    public string CustomerPhone { get; set; } = string.Empty;
    public string CustomerName { get; set; } = string.Empty;
    public decimal AmountOwed { get; set; }
    public string PaymentNumber { get; set; } = string.Empty;
    public string Channel { get; set; } = "sms";
}

[ApiController]
[Route("messaging")]
public class MessagingController : ControllerBase
{
    [HttpPost("send-reminder")]
    public IActionResult SendReminder([FromBody] ReminderRequestDto dto)
    {
        var text = $"Habari {dto.CustomerName}, kumbukumbu ya deni lako la KSh {dto.AmountOwed:F2}. Lipa kupitia {dto.PaymentNumber}. Asante! Sent via Duka Ledger";
        return Ok(new
        {
            Status = "dispatched",
            Channel = dto.Channel,
            RenderedText = text
        });
    }
}
