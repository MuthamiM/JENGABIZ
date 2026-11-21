using Microsoft.EntityFrameworkCore;
using DukaLedger.Api.Data;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container
builder.Services.AddControllers();
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

// Configure Database Provider (SQLite by default for zero-setup local dev & Windows, or Postgres)
var dbProvider = builder.Configuration.GetValue<string>("DatabaseProvider") ?? "Sqlite";

if (dbProvider.Equals("Postgres", StringComparison.OrdinalIgnoreCase))
{
    builder.Services.AddDbContext<AppDbContext>(options =>
        options.UseNpgsql(builder.Configuration.GetConnectionString("PostgresConnection")));
}
else
{
    builder.Services.AddDbContext<AppDbContext>(options =>
        options.UseSqlite(builder.Configuration.GetConnectionString("SqliteConnection") ?? "Data Source=duka_ledger.db"));
}

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.AllowAnyOrigin()
              .AllowAnyHeader()
              .AllowAnyMethod();
    });
});

var app = builder.Build();

// Automatically Initialize and Seed the Database on Startup
using (var scope = app.Services.CreateScope())
{
    var services = scope.ServiceProvider;
    try
    {
        var context = services.GetRequiredService<AppDbContext>();
        DbInitializer.Initialize(context);
        Console.WriteLine("=================================================");
        Console.WriteLine("✅ Duka Ledger C# Database Initialized & Seeded!");
        Console.WriteLine($"📊 Locations: {context.Locations.Count()}, Shops: {context.Shops.Count()}, Items: {context.Items.Count()}, Debtors: {context.Customers.Count()}");
        Console.WriteLine("=================================================");
    }
    catch (Exception ex)
    {
        Console.WriteLine($"❌ Error initializing database: {ex.Message}");
    }
}

app.UseSwagger();
app.UseSwaggerUI(c =>
{
    c.SwaggerEndpoint("/swagger/v1/swagger.json", "Duka Ledger API v1");
    c.RoutePrefix = "swagger";
});

app.UseCors();
app.UseAuthorization();
app.MapControllers();

app.MapGet("/health", (AppDbContext db) => new
{
    Status = "Healthy",
    Runtime = ".NET 8 ASP.NET Core",
    DatabaseProvider = dbProvider,
    TotalLocations = db.Locations.Count(),
    TotalShops = db.Shops.Count(),
    TotalCatalogItems = db.Items.Count(),
    TotalDebtors = db.Customers.Count(),
    TotalNotices = db.Notices.Count()
});

app.Run();
