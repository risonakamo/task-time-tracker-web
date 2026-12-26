export interface TimelineBar
{
    id:string
    title:string
    start:number
    end:number
    running:boolean
    lane:number
}

export interface TimelineLeafRow
{
    kind:"leaf"
    key:string
    title:string
    age:number
    bars:TimelineBar[]
    laneCount:number
}

export interface TimelineGroup
{
    kind:"group"
    key:string
    title:string
    level:number
    headingStart:number
    age:number
    start:number|null
    end:number|null
    children:Array<TimelineGroup|TimelineLeafRow>
}

export interface TimelineEntry extends TimeEntry
{
    apiOrder:number
}

function parseHeading(title:string):{level:number; title:string}|null
{
    const match=/^(#+)(?:\s+(.*)|$)/s.exec(title);
    if (!match) return null;
    return {level:match[1].length,title:(match[2]??"").trim()};
}

function effectiveEnd(entry:TimelineEntry,now:number):number
{
    if (entry.timeEnd<0 || entry.duration<0)
    {
        return Math.max(entry.timeStart,Math.min(now,entry.timeStart+600));
    }
    return Math.max(entry.timeStart,entry.timeEnd);
}

function assignLanes(bars:TimelineBar[]):number
{
    const laneEnds:number[]=[];
    for (const bar of [...bars].sort((a,b)=>a.start-b.start || a.end-b.end || a.id.localeCompare(b.id)))
    {
        let lane=laneEnds.findIndex(end=>end<=bar.start);
        if (lane<0) lane=laneEnds.length;
        laneEnds[lane]=Math.max(bar.end,bar.start+1);
        bar.lane=lane;
    }
    return Math.max(1,laneEnds.length);
}

export function buildTimeline(entries:TimeEntry[],now:number):TimelineGroup[]
{
    const sorted:TimelineEntry[]=entries.map((entry,apiOrder)=>({...entry,apiOrder}))
        .sort((a,b)=>a.timeStart-b.timeStart || a.apiOrder-b.apiOrder || a.id.localeCompare(b.id));
    const roots:TimelineGroup[]=[];
    const stack:TimelineGroup[]=[];
    let implicit:TimelineGroup|null=null;
    let groupSequence=0;

    const makeGroup=(title:string,level:number,headingStart:number):TimelineGroup=>({
        kind:"group",key:`group-${headingStart}-${groupSequence++}`,
        title,level,headingStart,age:headingStart,start:null,end:null,children:[],
    });

    for (const entry of sorted)
    {
        const heading=parseHeading(entry.title);
        if (heading)
        {
            while (stack.length>0 && stack[stack.length-1].level>=heading.level) stack.pop();
            const group=makeGroup(heading.title,heading.level,entry.timeStart);
            const parent=stack[stack.length-1];
            if (parent) parent.children.push(group);
            else roots.push(group);
            stack.push(group);
            continue;
        }

        let parent=stack[stack.length-1];
        if (!parent)
        {
            if (!implicit)
            {
                implicit=makeGroup("",0,entry.timeStart);
                roots.push(implicit);
            }
            parent=implicit;
        }
        parent.children.push({
            kind:"leaf",key:`leaf-${entry.id}`,title:entry.title.trim(),age:entry.timeStart,
            bars:[{id:entry.id,title:entry.title.trim(),start:entry.timeStart,
                end:effectiveEnd(entry,now),running:entry.timeEnd<0 || entry.duration<0,lane:0}],
            laneCount:1,
        });
    }

    const finishGroup=(group:TimelineGroup):void=>{
        const groupedLeaves=new Map<string,TimelineLeafRow>();
        const children:Array<TimelineGroup|TimelineLeafRow>=[];
        for (const child of group.children)
        {
            if (child.kind==="group")
            {
                finishGroup(child);
                children.push(child);
            }
            else
            {
                let row=groupedLeaves.get(child.title);
                if (!row)
                {
                    row={...child,bars:[],age:child.age,laneCount:1};
                    groupedLeaves.set(child.title,row);
                    children.push(row);
                }
                row.bars.push(...child.bars);
                row.age=Math.min(row.age,child.age);
            }
        }
        for (const child of children)
        {
            if (child.kind==="leaf") child.laneCount=assignLanes(child.bars);
        }
        children.sort((a,b)=>a.age-b.age || a.key.localeCompare(b.key));
        group.children=children;
        const descendantBars=children.flatMap(child=>child.kind==="group"
            ? (child.start===null?[]:[{start:child.start,end:child.end!}])
            : child.bars.map(bar=>({start:bar.start,end:bar.end})));
        if (descendantBars.length>0)
        {
            group.start=Math.min(...descendantBars.map(bar=>bar.start));
            group.end=Math.max(...descendantBars.map(bar=>bar.end));
            group.age=group.start;
        }
    };

    roots.forEach(finishGroup);
    roots.sort((a,b)=>a.age-b.age || a.headingStart-b.headingStart);
    return roots;
}
