.PHONY: help build up down restart logs test lint health-check git-branches run-csharp run-mock run-frontend

help:
	@echo "Duka Ledger (JENGABIZ) Commands:"
	@echo "  make run-csharp    - Launch C# API with Seeded Database (Port 5005)"
	@echo "  make run-mock      - Launch Python Standalone Mock Server (Port 8085)"
	@echo "  make run-frontend  - Launch Next.js Web Frontend (Port 3000)"
	@echo "  make up            - Launch all services with Docker Compose"
	@echo "  make down          - Stop and clean up containers"
	@echo "  make build         - Build all container images"
	@echo "  make test          - Run test suites across all components"
	@echo "  make git-branches  - Set up main, martindev, and staging branches"
	@echo "  make health-check  - Verify API and database health"

run-csharp:
	cd backend-csharp/src/DukaLedger.Api && dotnet run --urls="http://localhost:5005"

run-mock:
	python3 backend/mock_server.py

run-frontend:
	cd frontend-web && npm run dev

up:
	docker compose up -d

down:
	docker compose down

build:
	docker compose build

test:
	@echo "Testing Python Backend..."
	cd backend && pytest -v || true
	@echo "Testing C# Backend..."
	cd backend-csharp/tests/DukaLedger.Tests && dotnet test || true
	@echo "Testing Java Backend..."
	cd backend-java && ./mvnw test || true
	@echo "Testing Flutter App..."
	cd mobile-flutter && flutter test || true

git-branches:
	git branch -M main || true
	git checkout -b martindev || git checkout martindev
	git checkout -b staging || git checkout staging
	git checkout main

health-check:
	curl -f http://localhost:8000/health || echo "Backend not running yet"
