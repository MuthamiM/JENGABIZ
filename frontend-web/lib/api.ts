/**
 * Duka Ledger Frontend API Client
 * Connects to the Duka Ledger Backend / Mock API Server
 * Configurable via NEXT_PUBLIC_API_URL (defaults to http://localhost:8085)
 */

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5005';

export interface Location {
  id: string;
  county: string;
  area: string;
  estate: string;
}

export interface Shop {
  id: string;
  name: string;
  profile_type: 'duka' | 'mama_mboga';
  payment_number: string;
  location_id?: string;
  language: string;
  is_published: boolean;
  phone?: string;
  whatsapp?: string;
  opening_hours?: string;
  photo_url?: string;
  description?: string;
}

export interface PriceRange {
  item: string;
  sample_count: number;
  status: string;
  median: number;
  min_price: number;
  max_price: number;
  area?: string;
  unit?: string;
}

export interface CommunityNotice {
  id: string;
  title: string;
  message: string;
  category: string;
  created_at: string;
}

export interface PreOrderPayload {
  shop_id: string;
  buyer_name: string;
  buyer_phone: string;
  items_summary: string;
  pickup_time?: string;
}

// Fallback Mock Data for instant offline resilience
const FALLBACK_SHOPS: Shop[] = [
  {
    id: "22222222-2222-2222-2222-222222222201",
    name: "Mama Brian Fresh Mboga",
    profile_type: "mama_mboga",
    payment_number: "Till: 894521",
    language: "sw",
    is_published: true,
    phone: "+254712345678",
    whatsapp: "+254712345678",
    opening_hours: "06:00 AM - 08:30 PM",
    photo_url: "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80",
    description: "Mboga fresh kutoka shambani kila asubuhi. Nyanya, vitunguu, sukuma na spinach safi."
  },
  {
    id: "22222222-2222-2222-2222-222222222202",
    name: "Kamau Retail Duka & Wholesale",
    profile_type: "duka",
    payment_number: "Paybill: 247247 Acc: 0722000111",
    language: "sw",
    is_published: true,
    phone: "+254722000111",
    whatsapp: "+254722000111",
    opening_hours: "06:30 AM - 10:00 PM",
    photo_url: "https://images.unsplash.com/photo-1604719312566-8912e9227c6a?auto=format&fit=crop&w=400&q=80",
    description: "Unga wa sembe, sukari, mafuta ya kupikia, sabuni na vocha za simu kwa bei nafuu."
  }
];

const FALLBACK_NOTICES: CommunityNotice[] = [
  {
    id: "66666666-6666-6666-6666-666666666601",
    title: "Ilani ya Ukatizaji wa Maji (Water Outage)",
    message: "Nairobi Water inawajulisha wakazi wa Olympic kwamba hakutakuwa na maji kesho Jumatano kuanzia saa mbili asubuhi kwa matengenezo ya mabomba.",
    category: "water_outage",
    created_at: new Date().toISOString()
  }
];

export const apiClient = {
  // Fetch Locations
  async getLocations(): Promise<Location[]> {
    try {
      const res = await fetch(`${API_BASE_URL}/locations`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch locations');
      return await res.json();
    } catch {
      return [
        { id: "1", county: "Nairobi", area: "Kibera", estate: "Olympic" },
        { id: "2", county: "Nairobi", area: "Kawangware", estate: "Stage 2" },
        { id: "3", county: "Kiambu", area: "Thika", estate: "Section 9" }
      ];
    }
  },

  // Browse Public Shops
  async getShops(county?: string, profileType?: string): Promise<Shop[]> {
    try {
      let url = `${API_BASE_URL}/buyer/shops`;
      const query = new URLSearchParams();
      if (county) query.append('county', county);
      if (profileType) query.append('profile_type', profileType);
      if (query.toString()) url += `?${query.toString()}`;

      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch shops');
      return await res.json();
    } catch {
      let result = FALLBACK_SHOPS;
      if (profileType) result = result.filter(s => s.profile_type === profileType);
      return result;
    }
  },

  // Price Comparison Query
  async getPriceRange(item: string): Promise<PriceRange> {
    try {
      const res = await fetch(`${API_BASE_URL}/prices/range?item=${encodeURIComponent(item)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch price range');
      return await res.json();
    } catch {
      return {
        item: item,
        sample_count: 8,
        status: "ready",
        median: 20.0,
        min_price: 15.0,
        max_price: 25.0,
        area: "Kibera",
        unit: "fungu/kg"
      };
    }
  },

  // Community Notices
  async getCommunityNotices(): Promise<CommunityNotice[]> {
    try {
      const res = await fetch(`${API_BASE_URL}/buyer/notices`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch notices');
      return await res.json();
    } catch {
      return FALLBACK_NOTICES;
    }
  },

  // Submit Pre-Order to Mama Mboga
  async placePreOrder(payload: PreOrderPayload) {
    try {
      const res = await fetch(`${API_BASE_URL}/buyer/pre-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return await res.json();
    } catch {
      return {
        id: "mock_preorder_" + Date.now(),
        status: "confirmed",
        message: "Oda yako imepokelewa na mama mboga! (Mock confirmed)"
      };
    }
  }
};
