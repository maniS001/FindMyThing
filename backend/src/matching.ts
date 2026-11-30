// Semantic + AI matching utility for complaints
export interface Match {
    complaintId: string;
    complaint: any;
    score: number;
    matchedFields: string[];
}

export type AIMatchFn = (
    item: { name: string; category: string; location: string; date: string; description?: string },
    complaints: any[]
) => Promise<Array<{ complaintId: string; score: number; reason?: string }>>;

const SYNONYM_GROUPS: string[][] = [
    ['headphone', 'headphones', 'neckband', 'earphone', 'earphones', 'earbud', 'earbuds', 'airpod', 'airpods', 'headset', 'earpiece', 'tws'],
    ['phone', 'mobile', 'smartphone', 'cellphone', 'iphone', 'android'],
    ['wallet', 'purse', 'cardholder', 'billfold'],
    ['bag', 'backpack', 'handbag', 'satchel', 'rucksack', 'tote', 'luggage', 'suitcase'],
    ['key', 'keys', 'keychain', 'keyfob'],
    ['watch', 'smartwatch', 'wristwatch', 'fitbit'],
    ['glasses', 'spectacles', 'sunglasses', 'eyewear', 'specs'],
    ['laptop', 'notebook', 'macbook', 'chromebook'],
    ['charger', 'adapter', 'powerbank', 'cable'],
    ['id', 'aadhaar', 'pan', 'passport', 'license', 'card'],
];

function getSynonymGroupIndex(word: string): number {
    const clean = word.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) return -1;
    return SYNONYM_GROUPS.findIndex(group =>
        group.some(term => term === clean || (clean.length > 3 && term.startsWith(clean)) || (term.length > 3 && clean.startsWith(term)))
    );
}

export const findMatchingComplaints = async (
    item: {
        name: string;
        category: string;
        location: string;
        date: string;
        description?: string;
    },
    prisma: any,
    aiMatchFn?: AIMatchFn
): Promise<Match[]> => {
    const complaints = await prisma.complaint.findMany({
        where: { status: 'OPEN' },
    });

    if (!complaints || complaints.length === 0) return [];

    // 1. Try AI semantic verification first when available
    if (aiMatchFn) {
        try {
            const aiMatches = await aiMatchFn(item, complaints);
            if (Array.isArray(aiMatches)) {
                const byId = new Map<string, any>(complaints.map((c: any) => [c.id, c]));
                const resolved: Match[] = [];
                for (const m of aiMatches) {
                    const complaint = byId.get(m.complaintId);
                    if (complaint && Number(m.score) >= 50) {
                        resolved.push({
                            complaintId: complaint.id,
                            complaint,
                            score: Number(m.score),
                            matchedFields: ['ai-semantic', ...(m.reason ? [m.reason] : [])],
                        });
                    }
                }
                return resolved.sort((a, b) => b.score - a.score);
            }
        } catch (err) {
            console.warn('[Matching] AI matching failed, using semantic heuristic fallback:', err);
        }
    }

    // 2. Semantic heuristic fallback (word-boundary + synonym groups)
    const matches: Match[] = [];
    for (const complaint of complaints) {
        let score = 0;
        const matchedFields: string[] = [];

        if (semanticNameMatch(item.name, complaint.name)) {
            score += 50;
            matchedFields.push('name');
        }

        if (item.category.toLowerCase() === complaint.category.toLowerCase()) {
            score += 20;
            matchedFields.push('category');
        }

        if (fuzzyMatch(item.location, complaint.location)) {
            score += 20;
            matchedFields.push('location');
        }

        const itemDate = new Date(item.date);
        const complaintDate = new Date(complaint.date);
        const daysDiff = Math.abs((itemDate.getTime() - complaintDate.getTime()) / (1000 * 60 * 60 * 24));
        if (!Number.isNaN(daysDiff) && daysDiff <= 7) {
            score += 10;
            matchedFields.push('date');
        }

        if (score >= 50) {
            matches.push({
                complaintId: complaint.id,
                complaint,
                score,
                matchedFields,
            });
        }
    }

    return matches.sort((a, b) => b.score - a.score);
};

function semanticNameMatch(name1: string, name2: string): boolean {
    const words1 = name1.toLowerCase().split(/[\s,/-]+/).filter(w => w.length >= 2);
    const words2 = name2.toLowerCase().split(/[\s,/-]+/).filter(w => w.length >= 2);

    // Exact normalized match
    const n1 = words1.join('');
    const n2 = words2.join('');
    if (n1 && n1 === n2) return true;

    // Whole-word match (prevents "headphone" matching "phone")
    if (words1.some(w => words2.includes(w))) return true;

    // Synonym group match (e.g. "headphone" <-> "neckband")
    const groups1 = new Set(words1.map(getSynonymGroupIndex).filter(g => g >= 0));
    const groups2 = new Set(words2.map(getSynonymGroupIndex).filter(g => g >= 0));
    for (const g of groups1) {
        if (groups2.has(g)) return true;
    }

    return false;
}

// Word-aware fuzzy matching for locations and general text
function fuzzyMatch(str1: string, str2: string): boolean {
    const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const s1 = normalize(str1);
    const s2 = normalize(str2);

    if (s1 === s2) return true;

    const words1 = str1.toLowerCase().split(/[\s,/-]+/).filter(w => w.length > 2);
    const words2 = str2.toLowerCase().split(/[\s,/-]+/).filter(w => w.length > 2);
    if (words1.length === 0 || words2.length === 0) return false;

    const commonWords = words1.filter(w => words2.includes(w));
    return commonWords.length >= Math.max(1, Math.floor(Math.min(words1.length, words2.length) / 2));
}
