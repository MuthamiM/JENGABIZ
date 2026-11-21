"""
Database Seeder Script
Seeds the PostgreSQL database with the Canonical Master Locations,
Starter Item Packs, Sample Shops, and Debtors.
Usage:
    cd backend
    python -m app.seed
"""

import asyncio
from uuid import UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from app.database import AsyncSessionLocal, engine, Base
from app.features.location.models import Location
from app.features.shop.models import Shop
from app.features.catalog.models import Item
from app.features.credit.models import Customer
from app.features.buyer.models import CommunityNotice, PreOrder
from app.mock_data import (
    MOCK_LOCATIONS,
    MOCK_SHOPS,
    STARTER_PACKS,
    MOCK_CUSTOMERS,
    MOCK_NOTICES,
    MOCK_PREORDERS,
)

async def seed_database():
    print("Connecting to database and creating tables...")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async with AsyncSessionLocal() as session:
        print("Seeding Master Locations...")
        for loc in MOCK_LOCATIONS:
            existing = await session.execute(select(Location).where(Location.id == UUID(loc["id"])))
            if not existing.scalars().first():
                session.add(Location(
                    id=UUID(loc["id"]),
                    county=loc["county"],
                    area=loc["area"],
                    estate=loc["estate"]
                ))

        print("Seeding Sample Shops...")
        for s in MOCK_SHOPS:
            existing = await session.execute(select(Shop).where(Shop.id == UUID(s["id"])))
            if not existing.scalars().first():
                session.add(Shop(
                    id=UUID(s["id"]),
                    owner_id=UUID(s["owner_id"]),
                    name=s["name"],
                    profile_type=s["profile_type"],
                    payment_number=s["payment_number"],
                    location_id=UUID(s["location_id"]),
                    language=s["language"],
                    is_published=s["is_published"],
                    opening_hours=s["opening_hours"]
                ))

        print("Seeding Catalog Starter Packs for Shop 1...")
        shop1_id = UUID(MOCK_SHOPS[0]["id"])
        for item in STARTER_PACKS["mama_mboga"]:
            session.add(Item(
                shop_id=shop1_id,
                name=item["name"],
                unit=item["unit"],
                buy_price=item["buy_price"],
                sell_price=item["sell_price"],
                quantity=item["quantity"],
                low_stock_level=item["low_stock_level"]
            ))

        print("Seeding Customers & Debtors...")
        for c in MOCK_CUSTOMERS:
            existing = await session.execute(select(Customer).where(Customer.id == UUID(c["id"])))
            if not existing.scalars().first():
                session.add(Customer(
                    id=UUID(c["id"]),
                    shop_id=UUID(c["shop_id"]),
                    name=c["name"],
                    phone=c["phone"],
                    credit_limit=c["credit_limit"],
                    current_balance=c["current_balance"],
                    trust_score=c["trust_score"],
                    notes=c["notes"]
                ))

        print("Seeding Community Notices...")
        for n in MOCK_NOTICES:
            session.add(CommunityNotice(
                id=UUID(n["id"]),
                location_id=UUID(n["location_id"]),
                title=n["title"],
                message=n["message"],
                category=n["category"]
            ))

        await session.commit()
        print("✅ Database seeding completed successfully!")

if __name__ == "__main__":
    asyncio.run(seed_database())
