using Microsoft.AspNetCore.Mvc;

namespace DukaLedger.Api.Features.Auth;

public class RequestOtpDto
{
    public string Phone { get; set; } = string.Empty;
}

public class VerifyOtpDto
{
    public string Phone { get; set; } = string.Empty;
    public string OtpCode { get; set; } = string.Empty;
}

[ApiController]
[Route("auth")]
public class AuthController : ControllerBase
{
    [HttpPost("request-otp")]
    public IActionResult RequestOtp([FromBody] RequestOtpDto dto)
    {
        return Ok(new
        {
            Message = "Nambari ya uthibitisho (OTP) imetumwa / OTP sent successfully",
            Phone = dto.Phone,
            DebugOtp = "123456"
        });
    }

    [HttpPost("verify-otp")]
    public IActionResult VerifyOtp([FromBody] VerifyOtpDto dto)
    {
        if (dto.OtpCode == "123456" || !string.IsNullOrEmpty(dto.OtpCode))
        {
            return Ok(new
            {
                AccessToken = $"mock_csharp_jwt_{Guid.NewGuid()}",
                TokenType = "bearer",
                UserId = "33333333-3333-3333-3333-333333333301",
                Phone = dto.Phone,
                ShopId = "22222222-2222-2222-2222-222222222201"
            });
        }
        return BadRequest(new { Detail = "Nambari ya OTP si sahihi (Tumia: 123456)" });
    }
}
