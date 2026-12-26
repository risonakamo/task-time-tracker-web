<script lang="ts">
import {onMount,tick} from "svelte";
import {SvelteSet} from "svelte/reactivity";
import {getState} from "@/lib/ttt-api";
import {buildTimeline,type TimelineBar,type TimelineGroup,type TimelineLeafRow} from "./timeline-model";

interface VisibleRow
{
    key:string
    title:string
    depth:number
    group:TimelineGroup|null
    leaf:TimelineLeafRow|null
    hasChildren:boolean
    from:number|null
    to:number|null
}

interface TimelineDrag
{
    pointerId:number
    startX:number
    startScrollLeft:number
}

let tasks:TimeEntry[]=$state([]);
let loading:boolean=$state(true);
let loadError:string=$state("");
let now:number=$state(Date.now()/1000);
let expanded:SvelteSet<string>=$state(new SvelteSet());
let timelineScroll:HTMLDivElement|undefined=$state();
let zoomScale:number=$state(1);
let viewportWidth:number=$state(1000);
let dragState:TimelineDrag|null=$state(null);
let dayMode:boolean=$state(false);
let scrollX:number=$state(0);

const groups:TimelineGroup[]=$derived(buildTimeline(tasks,now));
const baseExtent=$derived.by(()=>{
    const starts:number[]=[];
    const ends:number[]=[];
    for (const entry of tasks)
    {
        starts.push(entry.timeStart);
        ends.push(entry.timeEnd<0 || entry.duration<0
            ? Math.max(entry.timeStart,Math.min(now,entry.timeStart+600))
            : Math.max(entry.timeStart,entry.timeEnd));
    }
    if (starts.length===0) return null;
    let min=Math.min(...starts);
    let max=Math.max(...ends);
    if (max-min<3600)
    {
        const center=(min+max)/2;
        min=center-1800;
        max=center+1800;
    }
    return {min,max};
});
const extent=$derived.by(()=>{
    if (!baseExtent || !dayMode) return baseExtent;
    const roundedRanges=groups
        .filter(group=>group.start!==null && group.end!==null)
        .map(group=>({start:dayStart(group.start!),end:dayEnd(group.end!)}));
    if (roundedRanges.length===0) return baseExtent;
    return {
        min:Math.min(baseExtent.min,...roundedRanges.map(range=>range.start)),
        max:Math.max(baseExtent.max,...roundedRanges.map(range=>range.end)),
    };
});
const baseChartWidth:number=$derived(extent
    ? Math.max(900,Math.min(2800,(extent.max-extent.min)/3600*70))
    : 900);
const labelColumnWidth:number=$derived(viewportWidth<=650?190:260);
const chartWidth:number=$derived(Math.max(400,viewportWidth-labelColumnWidth,baseChartWidth*zoomScale));
const dayBoundaries:number[]=$derived.by(()=>{
    if (!extent) return [];
    const first=new Date(extent.min*1000);
    first.setHours(6,0,0,0);
    if (first.getTime()/1000>extent.min) first.setDate(first.getDate()-1);
    const boundaries:number[]=[];
    for (const day=new Date(first);day.getTime()/1000<=extent.max;day.setDate(day.getDate()+1))
    {
        const boundary=new Date(day);
        boundary.setHours(6,0,0,0);
        const value=boundary.getTime()/1000;
        if (value>=extent.min && value<=extent.max) boundaries.push(value);
    }
    return boundaries;
});
const datePartFormatter=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric"});
const weekdayFormatter=new Intl.DateTimeFormat(undefined,{weekday:"short"});
const daySegments=$derived.by(()=>{
    if (!extent) return [] as Array<{left:number;width:number;label:string;dayNumber:number}>;
    const segments:Array<{left:number;width:number;label:string;dayNumber:number}>=[];
    let dayNumber=1;
    const first=new Date(extent.min*1000);
    first.setHours(6,0,0,0);
    if (first.getTime()/1000>extent.min) first.setDate(first.getDate()-1);
    for (const day=new Date(first);day.getTime()/1000<extent.max;day.setDate(day.getDate()+1))
    {
        const boundary=new Date(day);
        boundary.setHours(6,0,0,0);
        const next=new Date(boundary);
        next.setDate(next.getDate()+1);
        next.setHours(6,0,0,0);
        const start=Math.max(extent.min,boundary.getTime()/1000);
        const end=Math.min(extent.max,next.getTime()/1000);
        if (end<=start) continue;
        const left=position(start)/100*chartWidth;
        const right=position(end)/100*chartWidth;
        segments.push({
            left,width:right-left,
            label:`${datePartFormatter.format(boundary)}, ${weekdayFormatter.format(boundary)}`,
            dayNumber,
        });
        dayNumber++;
    }
    return segments;
});
const visibleRows:VisibleRow[]=$derived.by(()=>{
    const rows:VisibleRow[]=[];
    const visit=(group:TimelineGroup,depth:number):void=>{
        const range=group.start===null || group.end===null
            ? {from:null,to:null}
            : dayMode && depth===0
                ? {from:dayStart(group.start),to:dayEnd(group.end)}
                : {from:group.start,to:group.end};
        rows.push({key:group.key,title:group.title,depth,group,leaf:null,hasChildren:group.children.length>0,
            from:range.from,to:range.to});
        if (!expanded.has(group.key)) return;
        for (const child of group.children)
        {
            if (child.kind==="group") visit(child,depth+1);
            else rows.push({key:child.key,title:child.title,depth:depth+1,group:null,leaf:child,hasChildren:false,
                from:child.bars.length?Math.min(...child.bars.map(bar=>bar.start)):null,
                to:child.bars.length?Math.max(...child.bars.map(bar=>bar.end)):null});
        }
    };
    for (const group of groups) visit(group,0);
    return rows;
});
const ticks=$derived.by(()=>{
    if (!extent) return [] as number[];
    const span=extent.max-extent.min;
    const options=[300,600,900,1800,3600,7200,14400,21600,43200,86400,172800,604800,1209600,2592000,7776000,31536000];
    const target=span/Math.max(5,chartWidth/120);
    const step=options.find(value=>value>=target)??31536000;
    const first=Math.ceil(extent.min/step)*step;
    const result:number[]=[];
    for (let value=first;value<=extent.max;value+=step) result.push(value);
    return result;
});

const timeFormatter=new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const detailFormatter=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});

onMount(()=>{
    let alive=true;
    getState().then(state=>{
        if (alive) tasks=state.allTasks;
    }).catch(()=>{
        if (alive) loadError="Could not load task data.";
    }).finally(()=>{
        if (alive) loading=false;
    });
    const timer=window.setInterval(()=>now=Date.now()/1000,1000);
    return ()=>{
        alive=false;
        window.clearInterval(timer);
    };
});

$effect(()=>{
    const element=timelineScroll;
    if (!element) return;
    const resize=():void=>{
        viewportWidth=element.clientWidth;
    };
    const wheel=(event:WheelEvent):void=>{
        if (!event.shiftKey || !extent) return;
        event.preventDefault();
        const rect=element.getBoundingClientRect();
        const labelWidth=element.querySelector<HTMLElement>(".axis-label")?.getBoundingClientRect().width??labelColumnWidth;
        const pointerChartX=event.clientX-rect.left-labelWidth;
        const oldChartX=Math.max(0,Math.min(chartWidth,element.scrollLeft+pointerChartX));
        const anchor=oldChartX/chartWidth;
        const nextScale=Math.max(0.12,Math.min(8,zoomScale*Math.exp(-event.deltaY*0.002)));
        if (nextScale===zoomScale) return;
        zoomScale=nextScale;
        void tick().then(()=>{
            const nextWidth=chartWidth;
            element.scrollTo({left:Math.max(0,anchor*nextWidth-pointerChartX),behavior:"auto"});
        });
    };
    resize();
    window.addEventListener("resize",resize);
    element.addEventListener("wheel",wheel,{passive:false});
    return ()=>{
        window.removeEventListener("resize",resize);
        element.removeEventListener("wheel",wheel);
    };
});

function toggleGroup(key:string):void
{
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    expanded=new SvelteSet(expanded);
}

function collapseAll():void
{
    expanded=new SvelteSet();
}

function toggleDayMode():void
{
    dayMode=!dayMode;
}

function dayStart(value:number):number
{
    const date=new Date(value*1000);
    date.setHours(6,0,0,0);
    if (date.getTime()/1000>value) date.setDate(date.getDate()-1);
    return date.getTime()/1000;
}

function dayEnd(value:number):number
{
    const boundary=dayStart(value);
    if (Math.abs(boundary-value)<0.001) return boundary;
    const date=new Date(boundary*1000);
    date.setDate(date.getDate()+1);
    return date.getTime()/1000;
}

function position(value:number):number
{
    if (!extent) return 0;
    return Math.max(0,Math.min(100,(value-extent.min)/(extent.max-extent.min)*100));
}

function barStyle(bar:TimelineBar):string
{
    const left=position(bar.start);
    const right=position(bar.end);
    const width=Math.max(0.2,right-left);
    return `left:${left}%;width:${width}%;top:${8+bar.lane*18}px`;
}

function barLabel(bar:TimelineBar):string
{
    return `${bar.title || "Untitled task"}: ${detailFormatter.format(new Date(bar.start*1000))} – ${detailFormatter.format(new Date(bar.end*1000))}${bar.running?" (running, shown up to 10 minutes)":""}`;
}

function focusRow(row:VisibleRow):void
{
    if (!extent || row.from===null || row.to===null || !timelineScroll) return;
    const labelWidth=timelineScroll.querySelector<HTMLElement>(".axis-label")?.getBoundingClientRect().width??260;
    const visibleChartWidth=Math.max(0,timelineScroll.clientWidth-labelWidth);
    const center=(position(row.from)+position(row.to))/200*chartWidth;
    timelineScroll.scrollTo({left:Math.max(0,center-visibleChartWidth/2),behavior:"smooth"});
}

function startTimelineDrag(event:PointerEvent):void
{
    const element=event.currentTarget as HTMLDivElement;
    const target=event.target;
    if (event.button!==0 || !(target instanceof Element) || !target.closest(".chart")) return;
    const labelWidth=element.querySelector<HTMLElement>(".axis-label")?.getBoundingClientRect().width??labelColumnWidth;
    if (element.scrollWidth-element.clientWidth<=1 || event.clientX-element.getBoundingClientRect().left<labelWidth) return;
    event.preventDefault();
    dragState={pointerId:event.pointerId,startX:event.clientX,startScrollLeft:element.scrollLeft};
    element.setPointerCapture(event.pointerId);
}

function moveTimelineDrag(event:PointerEvent):void
{
    if (!dragState || event.pointerId!==dragState.pointerId || !timelineScroll) return;
    timelineScroll.scrollLeft=dragState.startScrollLeft-(event.clientX-dragState.startX);
}

function finishTimelineDrag(event:PointerEvent):void
{
    if (!dragState || event.pointerId!==dragState.pointerId) return;
    const element=event.currentTarget as HTMLDivElement;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    dragState=null;
}
</script>

<svelte:head>
    <title>Task Time Tracker: Timeline</title>
</svelte:head>

<header class="page-header">
    <div>
        <h1>Task timeline</h1>
    </div>
</header>

<div class="timeline-toolbar" aria-label="Timeline controls">
    <div class="toolbar-actions">
        <button class="collapse-all-button" onclick={collapseAll} disabled={expanded.size===0}>
            Collapse all
        </button>
        <button class="day-mode-button" onclick={toggleDayMode} aria-pressed={dayMode}
            aria-label={`Day mode ${dayMode?"on":"off"}`}>
            <span class="day-mode-label">Day mode</span>
            <span class="day-mode-state">{dayMode?"On":"Off"}</span>
        </button>
    </div>
</div>

{#if loading}
    <p class="message">Loading tasks…</p>
{:else if loadError}
    <p class="message error">{loadError}</p>
{:else if tasks.length===0}
    <p class="message">No task entries yet. Start tracking a task to see it here.</p>
{:else if extent}
    <main class="timeline-scroll" class:dragging={dragState!==null} bind:this={timelineScroll}
        onscroll={()=>scrollX=timelineScroll?.scrollLeft??0}
        onpointerdown={startTimelineDrag} onpointermove={moveTimelineDrag}
        onpointerup={finishTimelineDrag} onpointercancel={finishTimelineDrag}
        aria-label="Task timeline">
        <div class="timeline-content" style={`--chart-width:${chartWidth}px`}>
            <div class="axis-row">
                <div class="label-cell axis-label">Groups and tasks</div>
                <div class="chart axis-chart">
                    {#each daySegments as segment (segment.label+segment.left)}
                        <div class="day-date-segment" style={`left:${segment.left}px;width:${segment.width}px`}>
                            <span class="day-date-label" style={`transform:translateX(${Math.max(0,Math.min(scrollX-segment.left,segment.width-140))}px)`}>
                                <span class="day-counter">{segment.dayNumber}</span>
                                {segment.label}
                            </span>
                        </div>
                    {/each}
                    {#each dayBoundaries as boundary (boundary)}
                        <i class="day-boundary axis-boundary" style={`left:${position(boundary)}%`} title="6:00 AM local day boundary"></i>
                    {/each}
                    {#each ticks as tick (tick)}
                        <div class="tick" style={`left:${position(tick)}%`}>
                            <span>{timeFormatter.format(new Date(tick*1000))}</span>
                        </div>
                    {/each}
                </div>
            </div>
            {#each visibleRows as row (row.key)}
                {@const rowHeight=row.leaf?Math.max(34,row.leaf.laneCount*18+8):38}
                <div class={`timeline-row ${row.group?"group-row":"leaf-row"}`} style={`--row-height:${rowHeight}px`}>
                    <div class="label-cell" style={`--indent:${12+row.depth*18}px`}>
                        <div class="row-label-content">
                            {#if row.group}
                                <button class="group-toggle" aria-expanded={expanded.has(row.key)}
                                    aria-label={`${expanded.has(row.key)?"Collapse":"Expand"} ${row.title||"untitled group"}`}
                                    onclick={()=>toggleGroup(row.key)} disabled={!row.hasChildren}>
                                    <span class="chevron" aria-hidden="true">{row.hasChildren?(expanded.has(row.key)?"▾":"▸"):"·"}</span>
                                    <span class="row-title">{row.title||"(untitled group)"}</span>
                                </button>
                            {:else}
                                <span class="leaf-label row-title">{row.title||"(untitled task)"}</span>
                            {/if}
                            <button class="focus-button" onclick={()=>focusRow(row)} disabled={row.from===null}
                                aria-label={`Focus timeline on ${row.title||(row.group?"untitled group":"untitled task")}`}
                                title="Center this row in the timeline">
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                    <circle cx="12" cy="12" r="5.5"></circle>
                                    <path d="M12 1.75v4M12 18.25v4M1.75 12h4M18.25 12h4"></path>
                                </svg>
                            </button>
                        </div>
                    </div>
                    <div class="chart row-chart">
                        {#each dayBoundaries as boundary (boundary)}
                            <i class="day-boundary" style={`left:${position(boundary)}%`} title="6:00 AM local day boundary"></i>
                        {/each}
                        {#each ticks as tick (tick)}
                            <i class="grid-line" style={`left:${position(tick)}%`}></i>
                        {/each}
                        {#if row.group && row.group.start!==null && row.group.end!==null}
                            {@const groupBar:TimelineBar={id:row.group.key,title:row.group.title,start:row.from??row.group.start,end:row.to??row.group.end,running:false,lane:0}}
                            <span class="bar group-bar" role="img" style={barStyle(groupBar)} title={barLabel(groupBar)} aria-label={barLabel(groupBar)}></span>
                        {:else if row.leaf}
                            {#each row.leaf.bars as bar (bar.id)}
                                <span class={`bar task-bar ${bar.running?"running":""}`} role="img" style={barStyle(bar)} title={barLabel(bar)} aria-label={barLabel(bar)}></span>
                            {/each}
                        {/if}
                    </div>
                </div>
            {/each}
        </div>
    </main>
{/if}

<footer class="timeline-footer">
    <a class="back-link" href="/">← Back to tasks</a>
</footer>

<style lang="sass">
    @use "./timeline.sass"
</style>
