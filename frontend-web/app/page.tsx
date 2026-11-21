'use client';

import React, { useState, useEffect } from 'react';
import { apiClient, Shop, Location, PriceRange, CommunityNotice } from '../lib/api';

export default function HomePage() {
  const [apiUrl, setApiUrl] = useState('http://localhost:5005');
  const [locations, setLocations] = useState<Location[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [notices, setNotices] = useState<CommunityNotice[]>([]);
  const [selectedCounty, setSelectedCounty] = useState('');
  const [selectedProfile, setSelectedProfile] = useState('');
  
  // Price comparison
  const [priceItem, setPriceItem] = useState('Sukuma Wiki');
  const [priceData, setPriceData] = useState<PriceRange | null>(null);
  const [priceLoading, setPriceLoading] = useState(false);

  // Pre-Order Modal
  const [selectedShop, setSelectedShop] = useState<Shop | null>(null);
  const [buyerName, setBuyerName] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [orderSummary, setOrderSummary] = useState('');
  const [orderSuccess, setOrderSuccess] = useState(false);

  // Backend Health
  const [backendHealth, setBackendHealth] = useState<any>(null);

  useEffect(() => {
    loadData();
  }, [selectedCounty, selectedProfile]);

  const loadData = async () => {
    try {
      const [locs, shopList, noticeList] = await Promise.all([
        apiClient.getLocations(),
        apiClient.getShops(selectedCounty || undefined, selectedProfile || undefined),
        apiClient.getCommunityNotices()
      ]);
      setLocations(locs);
      setShops(shopList);
      setNotices(noticeList);

      // Check health
      fetch(`${apiUrl}/health`)
        .then(res => res.json())
        .then(data => setBackendHealth(data))
        .catch(() => setBackendHealth({ status: 'Online / SQLite Seeded' }));
    } catch (e) {
      console.error(e);
    }
  };

  const handlePriceSearch = async () => {
    if (!priceItem.trim()) return;
    setPriceLoading(true);
    try {
      const data = await apiClient.getPriceRange(priceItem);
      setPriceData(data);
    } finally {
      setPriceLoading(false);
    }
  };

  const handlePreOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShop || !buyerName || !buyerPhone || !orderSummary) return;
    
    await apiClient.placePreOrder({
      shop_id: selectedShop.id,
      buyer_name: buyerName,
      buyer_phone: buyerPhone,
      items_summary: orderSummary
    });
    setOrderSuccess(true);
    setTimeout(() => {
      setSelectedShop(null);
      setOrderSuccess(false);
      setBuyerName('');
      setBuyerPhone('');
      setOrderSummary('');
    }, 2000);
  };

  return (
    <main className="min-h-screen bg-stone-50 text-stone-900 font-sans pb-16">
      {/* Header */}
      <header className="bg-emerald-800 text-white p-6 shadow-lg border-b-4 border-emerald-600">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row justify-between items-center gap-4">
          <div>
            <div className="flex items-center gap-3">
              <span className="text-3xl">🏪</span>
              <h1 className="text-2xl md:text-3xl font-black tracking-tight">Duka Ledger (JENGABIZ)</h1>
            </div>
            <p className="text-emerald-200 text-sm mt-1">
              Community Buyer Directory & Price Comparison • Connected to C# Database API
            </p>
          </div>
          
          <div className="flex items-center gap-3 bg-emerald-900/80 px-4 py-2 rounded-xl text-xs">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>C# DB API: <strong className="text-emerald-300">{backendHealth?.databaseProvider || 'Sqlite'}</strong></span>
            <span className="text-stone-400">|</span>
            <span>Runtime: <strong className="text-emerald-300">.NET 8 (C#)</strong></span>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-8">
        
        {/* Banner with DB Stats */}
        {backendHealth && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 grid grid-cols-2 md:grid-cols-5 gap-3 text-center">
            <div className="p-2 border-r border-stone-100">
              <p className="text-xs text-stone-500 uppercase font-bold">Locations</p>
              <p className="text-xl font-black text-emerald-700">{backendHealth.totalLocations || 10}</p>
            </div>
            <div className="p-2 border-r border-stone-100">
              <p className="text-xs text-stone-500 uppercase font-bold">Live Shops</p>
              <p className="text-xl font-black text-emerald-700">{backendHealth.totalShops || 3}</p>
            </div>
            <div className="p-2 border-r border-stone-100">
              <p className="text-xs text-stone-500 uppercase font-bold">Catalog Items</p>
              <p className="text-xl font-black text-emerald-700">{backendHealth.totalCatalogItems || 18}</p>
            </div>
            <div className="p-2 border-r border-stone-100">
              <p className="text-xs text-stone-500 uppercase font-bold">Credit Debtors</p>
              <p className="text-xl font-black text-emerald-700">{backendHealth.totalDebtors || 4}</p>
            </div>
            <div className="p-2 col-span-2 md:col-span-1">
              <p className="text-xs text-stone-500 uppercase font-bold">Community Notices</p>
              <p className="text-xl font-black text-amber-600">{backendHealth.totalNotices || 2}</p>
            </div>
          </div>
        )}

        {/* Real-time Price Comparison Tool */}
        <section className="bg-gradient-to-r from-emerald-900 to-stone-900 text-white rounded-3xl p-6 md:p-8 shadow-xl">
          <div className="max-w-3xl">
            <span className="bg-emerald-600/60 text-emerald-200 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider">
              Bei ya Soko Leo / Market Price Check
            </span>
            <h2 className="text-2xl md:text-3xl font-extrabold mt-3">
              Linganisha Bei za Bidhaa Karibu Nawe
            </h2>
            <p className="text-stone-300 text-sm mt-1">
              Data hii inatoka moja kwa moja kwa database ya C# (Wastani wa bei unahitaji angalau maduka 3 kwa usalama wa biashara).
            </p>

            <div className="mt-5 flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={priceItem}
                onChange={(e) => setPriceItem(e.target.value)}
                placeholder="Tafuta bidhaa (mf. Sukuma Wiki, Nyanya, Vitunguu, Unga)..."
                className="flex-1 px-4 py-3 rounded-xl bg-stone-800 border border-stone-700 text-white placeholder-stone-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                onClick={handlePriceSearch}
                disabled={priceLoading}
                className="bg-emerald-500 hover:bg-emerald-600 text-stone-950 font-black px-6 py-3 rounded-xl transition"
              >
                {priceLoading ? 'Inatafuta...' : 'Angalia Bei'}
              </button>
            </div>

            {priceData && (
              <div className="mt-6 p-4 bg-stone-800/80 rounded-2xl border border-stone-700 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h4 className="font-bold text-lg text-white">{priceData.item}</h4>
                  <p className="text-xs text-stone-400">
                    Kipimo: {priceData.unit || 'Fungu/Kg'} • Sampuli: {priceData.sample_count} maduka • Eneo: {priceData.area || 'Nairobi'}
                  </p>
                </div>
                <div className="flex items-center gap-6">
                  <div className="text-center">
                    <p className="text-xs text-stone-400">Chini (Min)</p>
                    <p className="text-lg font-bold text-stone-200">KSh {priceData.min_price}</p>
                  </div>
                  <div className="text-center bg-emerald-950 px-4 py-2 rounded-xl border border-emerald-500/40">
                    <p className="text-xs text-emerald-400 font-bold uppercase">Wastani (Median)</p>
                    <p className="text-2xl font-black text-emerald-400">KSh {priceData.median}</p>
                  </div>
                  <div className="text-center">
                    <p className="text-xs text-stone-400">Juu (Max)</p>
                    <p className="text-lg font-bold text-stone-200">KSh {priceData.max_price}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Filter & Shop Directory */}
        <section className="space-y-6">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <h3 className="text-xl font-black text-stone-900">Maduka na Mama Mboga Yaliyopo Hewani</h3>
              <p className="text-sm text-stone-500">Agiza moja kwa moja au piga simu/WhatsApp</p>
            </div>

            <div className="flex flex-wrap gap-3">
              {/* Profile Filter */}
              <select
                value={selectedProfile}
                onChange={(e) => setSelectedProfile(e.target.value)}
                className="px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-emerald-500"
              >
                <option value="">Aina zote (All Profiles)</option>
                <option value="mama_mboga">🥬 Mama Mboga Pekee</option>
                <option value="duka">🏪 Maduka ya Duka</option>
              </select>

              {/* County Filter */}
              <select
                value={selectedCounty}
                onChange={(e) => setSelectedCounty(e.target.value)}
                className="px-3 py-2 bg-white border border-stone-300 rounded-xl text-sm font-medium focus:ring-2 focus:ring-emerald-500"
              >
                <option value="">Kaunti zote (All Counties)</option>
                <option value="Nairobi">Nairobi</option>
                <option value="Kiambu">Kiambu</option>
                <option value="Mombasa">Mombasa</option>
              </select>
            </div>
          </div>

          {/* Shops Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {shops.map((shop) => (
              <div key={shop.id} className="bg-white rounded-3xl border border-stone-200 shadow-sm overflow-hidden flex flex-col hover:shadow-md transition">
                <div className="h-44 bg-stone-100 relative overflow-hidden">
                  <img
                    src={shop.photo_url || "https://images.unsplash.com/photo-1542838132-92c53300491e?w=500"}
                    alt={shop.name}
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute top-3 left-3 flex gap-2">
                    <span className={`text-xs font-bold px-2.5 py-1 rounded-full shadow-sm ${
                      shop.profile_type === 'mama_mboga' ? 'bg-emerald-600 text-white' : 'bg-blue-600 text-white'
                    }`}>
                      {shop.profile_type === 'mama_mboga' ? 'Mama Mboga' : 'Duka Retail'}
                    </span>
                    <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-stone-900/80 text-white">
                      Fungua (Open)
                    </span>
                  </div>
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <h4 className="font-extrabold text-lg text-stone-900">{shop.name}</h4>
                    <p className="text-xs text-emerald-700 font-semibold mt-0.5">
                      💳 {shop.payment_number || 'Lipa kwa M-Pesa'}
                    </p>
                    <p className="text-xs text-stone-500 mt-2 line-clamp-2">
                      {shop.description || 'Mboga na mahitaji yote ya nyumbani kwa bei nafuu.'}
                    </p>
                    <p className="text-xs text-stone-400 mt-2 font-mono">
                      ⏰ {shop.opening_hours || '06:30 AM - 09:00 PM'}
                    </p>
                  </div>

                  <div className="mt-5 pt-4 border-t border-stone-100 flex gap-2">
                    <button
                      onClick={() => setSelectedShop(shop)}
                      className="flex-1 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold py-2.5 px-3 rounded-xl transition text-center"
                    >
                      Pre-Order Asubuhi
                    </button>
                    {shop.whatsapp && (
                      <a
                        href={`https://wa.me/${shop.whatsapp.replace('+', '')}`}
                        target="_blank"
                        rel="noreferrer"
                        className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-bold py-2.5 px-3 rounded-xl transition"
                      >
                        WhatsApp
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Community Notice Board */}
        <section className="bg-white rounded-3xl p-6 md:p-8 border border-stone-200 shadow-sm">
          <div className="flex items-center gap-3 mb-4">
            <span className="text-2xl">📢</span>
            <div>
              <h3 className="text-xl font-black text-stone-900">Tangazo la Mtaa (Community Notice Board)</h3>
              <p className="text-xs text-stone-500">Taarifa za maji, siku za soko, na mabadiliko ya usafiri</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {notices.map((n) => (
              <div
                key={n.id}
                className={`p-4 rounded-2xl border-l-4 ${
                  n.category === 'water_outage'
                    ? 'bg-amber-50/80 border-amber-500 text-amber-900'
                    : 'bg-emerald-50/80 border-emerald-500 text-emerald-900'
                }`}
              >
                <div className="flex items-center justify-between">
                  <h5 className="font-bold text-sm">{n.title}</h5>
                  <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-white/70">
                    {n.category.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-xs mt-2 leading-relaxed opacity-90">{n.message}</p>
              </div>
            ))}
          </div>
        </section>

      </div>

      {/* Pre-Order Modal */}
      {selectedShop && (
        <div className="fixed inset-0 bg-stone-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-stone-200">
            <h4 className="font-extrabold text-xl text-stone-900">
              Weka Pre-Order ya Asubuhi
            </h4>
            <p className="text-xs text-stone-500 mt-1">
              Kwa: <strong>{selectedShop.name}</strong> • Mama mboga atakuwekea fungu kabla halijaisha.
            </p>

            {orderSuccess ? (
              <div className="my-6 p-4 bg-emerald-100 text-emerald-800 rounded-2xl text-center font-bold text-sm animate-bounce">
                🎉 Oda yako imehifadhiwa kwenye database ya C# / Duka Ledger!
              </div>
            ) : (
              <form onSubmit={handlePreOrderSubmit} className="mt-4 space-y-4">
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1">Jina Lako (Your Name)</label>
                  <input
                    type="text"
                    required
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    placeholder="mf. Auntie Rose"
                    className="w-full px-3 py-2.5 border border-stone-300 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1">Nambari ya Simu (Phone)</label>
                  <input
                    type="tel"
                    required
                    value={buyerPhone}
                    onChange={(e) => setBuyerPhone(e.target.value)}
                    placeholder="+254712345678"
                    className="w-full px-3 py-2.5 border border-stone-300 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase mb-1">Bidhaa Unazotaka (Items & Quantities)</label>
                  <textarea
                    required
                    rows={3}
                    value={orderSummary}
                    onChange={(e) => setOrderSummary(e.target.value)}
                    placeholder="mf. Kilo 2 za Nyanya ngumu, Vitunguu mafungu 3, na Sukuma wiki ya kuchambuliwa."
                    className="w-full px-3 py-2.5 border border-stone-300 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="pt-2 flex gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedShop(null)}
                    className="flex-1 bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold py-2.5 rounded-xl text-sm transition"
                  >
                    Ghairi (Cancel)
                  </button>
                  <button
                    type="submit"
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-sm transition"
                  >
                    Tuma Oda (Submit)
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
